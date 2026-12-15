// PowerDesigner 16.x XML. Local Id/Ref values are scoped to one document.
const { randomUUID } = require('crypto');

const escapeXml = value => String(value)
    .replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const attr = (tag, value) => (value == null || value === '' ? '' :
    `<a:${tag}>${escapeXml(value)}</a:${tag}>\n`);
const collection = (tag, body) => (body ? `<c:${tag}>\n${body}</c:${tag}>\n` : '');
const ref = (tag, id) => `<o:${tag} Ref="${id}"/>\n`;
const link = (tag, kind, id) => collection(tag, ref(kind, id));
const names = (code, name, comment) => attr('Name', name || code) + attr('Code', code)
    + attr('Comment', comment);
const enabled = v => v === true || v === 1 || v === '1';
const guid = () => randomUUID().toUpperCase();

function columnData(f) {
    const base = f.dbDataType || f.baseDataType || '';
    const length = Number(f.dataLen) > 0 ? f.dataLen : '';
    const scale = length && f.numScale != null ? f.numScale : '';
    const suffix = length && !base.includes('(')
        ? `(${length}${scale === '' ? '' : ',' + scale})` : '';
    return names(f.defKey, f.defName, f.intro) + attr('DataType', base + suffix)
        + attr('Length', length) + attr('Precision', scale)
        + attr('DefaultValue', f.defaultValue)
        + attr('Identity', enabled(f.autoIncrement) ? 1 : '')
        + attr('Column.Mandatory', enabled(f.notNull) || enabled(f.primaryKey) ? 1 : '');
}

function exportPdm({ project, profile }) {
    let count = 1;
    const next = () => `o${++count}`;
    const now = Math.floor(Date.now() / 1000);
    const modelId = next();
    const uuid = guid();
    const object = (type, id, body, objectId = guid()) =>
        `<o:${type} Id="${id}">\n${attr('ObjectID', objectId)}${body}</o:${type}>\n`;
    const tables = new Map();
    const owners = new Map();
    let skippedIndexes = 0;
    const tableXml = (project.entities || []).filter(e => e.type === 'P').map(e => {
        const table = { id: next(), fields: new Map(), pk: [], entity: e };
        tables.set(e.id, table);
        const columns = (e.fields || []).map(f => {
            const id = next();
            table.fields.set(f.id, id);
            if (enabled(f.primaryKey)) table.pk.push(id);
            return object('Column', id, columnData(f));
        }).join('');
        // Discard the imported order if the user has since changed key membership.
        const ordered = (e.primaryOrder || []).map(field => table.fields.get(field));
        if (ordered.length === table.pk.length && table.pk.every(id => ordered.includes(id))) {
            table.pk = ordered;
        }
        let keys = '';
        if (table.pk.length) {
            table.key = next();
            keys = object('Key', table.key, names('PK_' + e.defKey)
                + collection('Key.Columns', table.pk.map(id => ref('Column', id)).join('')));
        }
        const indexes = (e.indexes || []).map(index => {
            const fields = index.fields || [];
            if (!fields.length || fields.some(f => !table.fields.has(f.fieldId))) {
                skippedIndexes += 1;
                return '';
            }
            const parts = fields.map(f => object('IndexColumn', next(),
                attr('Sort', f.sortType === 'DESC' ? 'D' : '')
                + link('Column', 'Column', table.fields.get(f.fieldId)))).join('');
            return object('Index', next(), names(index.defKey, index.defName, index.intro)
                + attr('Unique', index.type === 'UNIQUE' ? 1 : '') + collection('IndexColumns', parts));
        }).join('');
        if (e.schemaName && !owners.has(e.schemaName)) owners.set(e.schemaName, next());
        return object('Table', table.id, names(e.defKey, e.defName, e.intro)
            + (e.schemaName ? link('Owner', 'User', owners.get(e.schemaName)) : '')
            + collection('Columns', columns) + collection('Keys', keys)
            + collection('Indexes', indexes)
            + (table.key ? link('PrimaryKey', 'Key', table.key) : ''));
    }).join('');
    if (!tables.size) throw new Error('当前项目没有可导出的物理表。');
    const users = Array.from(owners, ([name, id]) => object('User', id, names(name))).join('');

    // Field edges follow PDMaas BatchGenEr: source = parent, target = child.
    const relations = new Map();
    let skippedEdges = 0;
    (project.diagrams || []).filter(d => d.type === 'P').forEach(d => {
        const cells = d.cellsData || [];
        const nodes = new Map(cells.filter(c => c.originData && tables.has(c.originData.id))
            .map(c => [c.id, tables.get(c.originData.id)]));
        const grouped = new Map();
        cells.filter(c => c.source && c.target).forEach(({ source, target, constraint }) => {
            let parent = nodes.get(source.cell);
            let child = nodes.get(target.cell);
            if (!parent || !child) return;
            let from = parent.fields.get((source.originPort || source.port || '').replace(/_(in|out)$/, ''));
            let to = child.fields.get((target.originPort || target.port || '').replace(/_(in|out)$/, ''));
            if (constraint?.code) {
                const key = JSON.stringify([parent.id, child.id, constraint.code]);
                if (!grouped.has(key)) grouped.set(key, {parent, child, constraint, joins: []});
                grouped.get(key).joins.push({from, to, order: constraint.order});
                return;
            }
            if (!parent.pk.includes(from) && child.pk.includes(to)) {
                [parent, child] = [child, parent];
                [from, to] = [to, from];
            }
            // Never turn a partial composite key or a generic drawing line into a constraint.
            if (!to || parent.pk.length !== 1 || parent.pk[0] !== from || from === to) {
                skippedEdges += 1;
                return;
            }
            const pair = from + ':' + to;
            if (relations.has(pair)) return;
            const code = 'FK_' + child.entity.defKey + '_' + parent.entity.defKey + '_' + (relations.size + 1);
            addRelation(pair, code, parent, child, [[from, to]]);
        });
        grouped.forEach(({parent, child, constraint, joins}, key) => {
            const pairs = joins.sort((a, b) => a.order - b.order).map(j => [j.from, j.to]);
            if (pairs.length !== constraint.size || !matchesKey(parent, child, pairs)) {
                skippedEdges += 1;
            } else if (!relations.has(key)) {
                addRelation(key, constraint.code, parent, child, pairs);
            }
        });
    });

    function addRelation(key, code, parent, child, pairs) {
        const id = next();
        const joins = pairs.map(([from, to]) => object('ReferenceJoin', next(),
            link('Object1', 'Column', from) + link('Object2', 'Column', to))).join('');
        const xml = object('Reference', id, names(code) + attr('Cardinality', '0..*')
            + link('ParentTable', 'Table', parent.id) + link('ChildTable', 'Table', child.id)
            + link('ParentKey', 'Key', parent.key) + collection('Joins', joins));
        relations.set(key, { id, parent, child, xml });
    }

    function matchesKey(parent, child, pairs) {
        return parent?.key && child && pairs.length === parent.pk.length &&
            pairs.every(([from, to], i) => from && to && from === parent.pk[i]);
    }

    // A database constraint supplies ordered joins, including composite foreign keys.
    for (const fk of project.foreignKeys || []) {
        const parent = tables.get(fk.parent);
        const child = tables.get(fk.child);
        const pairs = fk.pairs.map(([from, to]) => [parent?.fields.get(from), child?.fields.get(to)]);
        if (!matchesKey(parent, child, pairs)) {
            skippedEdges += 1;
        } else {
            addRelation(fk.code, fk.code, parent, child, pairs);
        }
    }
    const refs = Array.from(relations.values());
    const diagramId = next();
    const width = Math.ceil(Math.sqrt(tables.size));
    let y = 0;
    let bottom = 0;
    const rect = (x1, y1, x2, y2) => `((${x1},${y1}),(${x2},${y2}))`;
    const symbols = Array.from(tables.values(), (t, i) => {
        if (i % width === 0) y = bottom - 3200;
        const x = (i % width) * 17500;
        const low = y - 1600 - 460 * t.fields.size;
        bottom = Math.min(bottom, low);
        t.symbol = next();
        t.center = [x + 7000, (low + y) / 2];
        return object('TableSymbol', t.symbol, attr('Rect', rect(x, low, x + 14000, y))
            + attr('FillColor', 16777215) + link('Object', 'Table', t.id));
    });
    refs.forEach(({ id, child, parent }) => {
        const [x, a] = child.center;
        const [z, b] = parent.center;
        symbols.push(object('ReferenceSymbol', next(),
            attr('Rect', rect(Math.min(x, z) - 400, Math.min(a, b) - 400,
                Math.max(x, z) + 400, Math.max(a, b) + 400))
            + attr('ListOfPoints', x === z && a === b
                ? `((${x},${a}),(${x+8000},${a}),(${x+8000},${a+600}),(${x},${a+600}))`
                : rect(x, a, z, b))
            + attr('ArrowStyle', 1) + link('SourceSymbol', 'TableSymbol', child.symbol)
            + link('DestinationSymbol', 'TableSymbol', parent.symbol) + link('Object', 'Reference', id)));
    });
    const diagram = object('PhysicalDiagram', diagramId, names('Overview', '物理模型总览')
        + collection('Symbols', symbols.join('')));
    const name = project.name || 'PDMaas';
    const dialect = profile?.project?.dbDialect || '';
    const dbms = {
        MySQL: ['MySQL 5.0', 'MYSQL50', 'mysql50', 'F4F16ECD-F2F1-4006-AF6F-638D5C65F35E'],
        PostgreSQL: ['PostgreSQL 9.x', 'PGSQL9', 'pgsql9', '83063C86-4E0A-4954-BF00-620C0D0F02D8'],
    }[dialect];
    let shortcut = '';
    let target = '';
    if (dbms) {
        const [label, code, file, targetId] = dbms;
        const classId = '4BA9F647-DAB1-11D1-9944-006097355D9B';
        const shortcutId = next();
        shortcut = object('Shortcut', shortcutId, names(code, label)
            + attr('TargetID', targetId) + attr('TargetClassID', classId));
        target = object('TargetModel', next(), names(code, label)
            + attr('TargetModelURL', 'file:///%_DBMS%/' + file + '.xdb')
            + attr('TargetModelID', targetId) + attr('TargetModelClassID', classId)
            + link('SessionShortcuts', 'Shortcut', shortcutId));
    }
    const model = object('Model', modelId, names(name, name, project.describe)
        + attr('CreationDate', now) + attr('ModificationDate', now)
        + collection('DBMS', shortcut) + collection('PhysicalDiagrams', diagram) + link('DefaultDiagram', 'PhysicalDiagram', diagramId)
        + collection('Users', users) + collection('Tables', tableXml)
        + collection('References', refs.map(r => r.xml).join('')) + collection('TargetModels', target), uuid);
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n'
        + `<?PowerDesigner AppLocale="UTF16" ID="{${uuid}}" Label="" LastModificationDate="${now}" Name="${escapeXml(name)}" Objects="${count - symbols.length}" Symbols="${symbols.length}" Target="${escapeXml(dbms ? dbms[0] : dialect)}" Type="{CDE44E21-9669-11D1-9914-006097355D9B}" signature="PDM_DATA_MODEL_XML" version="16.5.0.3982"?>\n`
        + '<Model xmlns:a="attribute" xmlns:c="collection" xmlns:o="object">\n'
        + '<o:RootObject Id="o1">\n' + collection('Children', model) + '</o:RootObject>\n</Model>\n';
    return { xml, bound: !!dbms, tables: tables.size, references: refs.length, skippedEdges, skippedIndexes };
}

module.exports = { exportPdm };
