// Build a new project from catalog metadata only. Never serialize a connection or a live user profile.
const { randomUUID } = require('crypto');
const defaults = require('./default_profile.json');
const diagramDefaults = require('./DiagramSettingP.json');

const uuid = () => randomUUID().toUpperCase();
const orBlank = value => (value == null ? '' : value);
const clone = value => JSON.parse(JSON.stringify(value));
const refs = items => items.map((item, i) => ({
    refObjectId: item.id, refObjectType: 'P', orderValue: i + 1,
}));

function reverseModel(source) {
    const {name, entities, foreignKeys = []} = source.project;
    if (!entities.length) throw new Error('没有可导入的物理表。');
    const dialect = source.profile.project.dbDialect;
    const profile = clone(defaults);
    profile.project = {...profile.project, branch: 'master', dbDialect: dialect,
        schema: null, status: 'EDIT', allow: 'W'};
    const groups = new Map();
    function groupFor(schema) {
        if (!groups.has(schema)) {
            groups.set(schema, {id: uuid(), defKey: schema || '默认分组', defName: '', bindSchema: schema ? 1 : 0,
                children: null, peerOrder: groups.size + 1, classifyType: 'NONE', manualClassify: '[]',
                entityRefs: [], diagramRefs: []});
        }
        return groups.get(schema);
    }
    const lookup = new Map();
    const warnings = [...(source.warnings || [])];
    const diagram = {id: uuid(), defKey: 'Overview', defName: '物理模型总览', type: 'P',
        categoryId: null, entityRelationRank: 'F', cellsData: [], props: clone(diagramDefaults)};
    const width = Math.ceil(Math.sqrt(entities.length));
    let top = 0;
    let nextRow = 0;
    const tables = entities.map((t, i) => {
        const id = uuid();
        const group = groupFor(t.schemaName || '');
        group.entityRefs.push({refObjectId: id, refObjectType: 'P', orderValue: group.entityRefs.length + 1});
        const fields = t.fields.map((field, order) => {
            const base = profile.global.dataTypes.find(d => d.dbDataType?.[dialect] === field.dbDataType);
            return {
                id: uuid(), defKey: field.defKey, defName: field.defName || '', intro: field.intro || '',
                orderValue: order + 1, baseDataType: base?.defKey || field.dbDataType,
                dbDataType: field.dbDataType, dataLen: orBlank(field.dataLen), numScale: orBlank(field.numScale),
                primaryKey: field.primaryKey ? 1 : 0, notNull: field.notNull || field.primaryKey ? 1 : 0,
                autoIncrement: field.autoIncrement ? 1 : 0, defaultValue: orBlank(field.defaultValue),
                bizDomainType: '', origin: 'IMPORT',
            };
        });
        const ids = new Map(t.fields.map((field, j) => [field.id, fields[j].id]));
        const indexes = (t.indexes || []).filter(index => {
            const valid = index.fields.length && index.fields.every(f => ids.has(f.fieldId));
            if (!valid) warnings.push(`跳过无法匹配字段的索引 ${t.defKey}.${index.defKey}。`);
            return valid;
        }).map(index => ({
            id: uuid(), defKey: index.defKey, type: index.type, defName: '', intro: '',
            fields: index.fields.map(f => ({id: uuid(), fieldId: ids.get(f.fieldId),
                fieldDefKey: f.fieldDefKey || f.fieldId, sortType: f.sortType || 'ASC'})),
        }));
        if (i % width === 0) top = nextRow;
        const height = 68 + 26 * fields.length;
        nextRow = Math.max(nextRow, top + height + 100);
        const cell = uuid();
        diagram.cellsData.push({
            id: cell, shape: 'physical-entity-node', cellType: 'physical-entity-node',
            originData: {id}, position: {x: (i % width) * 580, y: top},
            size: {width: 460, height}, entityRelationRank: 'F', autoSize: false,
            entityDisplay: clone(diagram.props.entityDisplay), entitySetting: clone(diagram.props.entitySetting),
            tools: ['node-size', 'highlight-node', 'link-node'],
        });
        lookup.set(t.id, {cell, ids});
        return {id, type: 'P', defKey: t.defKey, defName: t.defName || '', schemaName: t.schemaName,
            intro: t.intro || '', fields, indexes, categoryId: group.id,
            primaryOrder: (t.primaryOrder || []).map(key => ids.get(key))};
    });
    let skipped = 0;
    for (const fk of foreignKeys) {
        const parent = lookup.get(fk.parent);
        const child = lookup.get(fk.child);
        if (!parent || !child || fk.pairs.some(([a, b]) => !parent.ids.has(a) || !child.ids.has(b))) {
            skipped += 1;
            continue;
        }
        fk.pairs.forEach(([a, b], order) => diagram.cellsData.push({
            id: uuid(), shape: 'edge', cellType: 'edge', zIndex: 0, tools: [], labels: [],
            source: {cell: parent.cell, port: parent.ids.get(a) + '_out'},
            target: {cell: child.cell, port: child.ids.get(b) + '_in'},
            constraint: {code: fk.code, order, size: fk.pairs.length},
            attrs: {line: {stroke: '#8f8f8f', sourceMarker: {name: 'er-1'}, targetMarker: {name: 'er-n'}}},
            connector: {name: 'rounded'}, router: {name: 'manhattan'},
        }));
    }
    if (skipped) warnings.push(`跳过 ${skipped} 条跨模式或无法匹配的外键。`);
    const categories = [...groups.values()];
    diagram.categoryId = categories[0].id;
    categories[0].diagramRefs = refs([diagram]);
    const project = {avatar: '', name, homeCoverDiagram: diagram.id, categories, entities: tables, diagrams: [diagram],
        flat: {entityRefs: refs(tables), diagramRefs: refs([diagram])}};
    return {data: {id: uuid(), profile, project, updateTime: Date.now()}, warnings};
}

module.exports = {reverseModel};
