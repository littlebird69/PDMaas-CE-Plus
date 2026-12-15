const {reverseModel} = require('./reverseModel');

function children(node, tag) {
    return Array.from(node?.childNodes || []).filter(el => el.nodeName === tag);
}
const first = (node, tag) => children(node, tag)[0];
const attr = (node, key) => first(node, 'a:' + key)?.textContent || '';
const id = node => node?.getAttribute('Id');
const code = node => attr(node, 'Code') || attr(node, 'Name') || id(node);
const name = node => attr(node, 'Name') === code(node) ? '' : attr(node, 'Name');
const group = (node, container, type) => children(first(node, 'c:' + container), 'o:' + type);
const ref = (node, container, type) => group(node, container, type)[0]?.getAttribute('Ref');
const yes = value => /^(1|true|yes)$/i.test(value);

function decodePdm(bytes) {
    const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
        : (bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8');
    return new TextDecoder(encoding, {fatal: true}).decode(bytes);
}

function importPdm(xml, fileName, parser = new DOMParser()) {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('不支持含有 DTD 或实体声明的文件。');
    const doc = parser.parseFromString(xml, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length || doc.documentElement?.nodeName !== 'Model') {
        throw new Error('无法识别 PDM。请在 PowerDesigner 中另存为 XML 格式的物理模型。');
    }
    // Some tools omit o:RootObject and put all collections directly under Model.
    const all = tag => Array.from(doc.getElementsByTagName('o:' + tag)).filter(n => id(n));
    const model = all('Model')[0] || doc.documentElement;
    const target = attr(group(model, 'DBMS', 'Shortcut')[0] || group(model, 'DBMS', 'ShortCut')[0], 'Name') ||
        xml.slice(0, 2048).match(/\bTarget="([^"]*)"/)?.[1] || '';
    const dialect = ['DaMeng','MySQL','PostgreSQL','Oracle','SQLServer','SQLite','DB2']
        .find(k => target.replace(/\s/g, '').toUpperCase().includes(k.toUpperCase()));
    const warnings = [];
    if (!dialect) warnings.push('未识别数据库类型，暂用达梦类型配置。');
    const users = new Map(all('User').map(n => [id(n), code(n)]));
    const tables = new Map();
    for (const t of all('Table')) {
        if (tables.has(id(t))) throw new Error('PDM 包含重复表标识，无法安全导入。');
        const primary = ref(t, 'PrimaryKey', 'Key');
        const key = group(t, 'Keys', 'Key').find(k => id(k) && id(k) === primary);
        const pk = group(key, 'Key.Columns', 'Column').map(c => c.getAttribute('Ref'));
        const fields = group(t, 'Columns', 'Column').filter(id).map(c => {
            const raw = attr(c, 'DataType').trim();
            const sized = raw.match(/^([^()]+)\(\s*(\d+)(?:\s*,\s*(\d+))?\s*\)$/);
            const length = sized?.[2] || attr(c, 'Length');
            const scale = sized?.[3] || attr(c, 'Precision');
            const primaryKey = pk.length ? pk.includes(id(c)) : yes(attr(c, 'PrimaryKey'));
            return {id: id(c), defKey: code(c), defName: name(c), intro: attr(c, 'Comment'),
                dbDataType: sized ? sized[1].trim() : raw, dataLen: length ? Number(length) : '',
                numScale: scale ? Number(scale) : '', primaryKey,
                notNull: primaryKey || yes(attr(c, 'Column.Mandatory')),
                autoIncrement: yes(attr(c, 'Identity')), defaultValue: attr(c, 'DefaultValue')};
        });
        const names = new Map(fields.map(f => [f.id, f.defKey]));
        if (names.size !== fields.length || pk.some(k => !names.has(k))) {
            throw new Error('主键或字段标识无效，请检查表 ' + code(t));
        }
        const indexes = group(t, 'Indexes', 'Index').filter(id).map(index => ({
            defKey: code(index), type: yes(attr(index, 'Unique')) ? 'UNIQUE' : 'NORMAL',
            fields: group(index, 'IndexColumns', 'IndexColumn').map(col => {
                const fieldId = ref(col, 'Column', 'Column');
                return {fieldId, fieldDefKey: names.get(fieldId),
                    sortType: /^(D|DESC)$/i.test(attr(col, 'Sort')) ? 'DESC' : 'ASC'};
            }),
        }));
        tables.set(id(t), {id: id(t), defKey: code(t), defName: name(t), intro: attr(t, 'Comment'),
            schemaName: users.get(ref(t, 'Owner', 'User')) || '', fields, indexes,
            primaryOrder: pk.length ? pk : fields.filter(f => f.primaryKey).map(f => f.id)});
    }
    if (!tables.size) throw new Error('此 PDM 中没有找到物理表。');
    const foreignKeys = [];
    for (const r of all('Reference')) {
        const pairs = group(r, 'Joins', 'ReferenceJoin').map(j =>
            [ref(j, 'Object1', 'Column'), ref(j, 'Object2', 'Column')]);
        if (pairs.length) foreignKeys.push({code: code(r), pairs,
            parent: ref(r, 'ParentTable', 'Table'), child: ref(r, 'ChildTable', 'Table')});
        else warnings.push('跳过没有字段映射的外键 ' + code(r));
    }
    return reverseModel({profile: {project: {dbDialect: dialect || 'DaMeng'}}, warnings,
        project: {name: fileName || attr(model, 'Name') || 'PDM', entities: [...tables.values()], foreignKeys}});
}
module.exports = {importPdm, decodePdm};
