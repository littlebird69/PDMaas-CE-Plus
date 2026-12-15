const assert = require('node:assert/strict');
const fs = require('node:fs');
const { DOMParser } = require('@xmldom/xmldom');
const { exportPdm } = require('../src/lib/pdm');

function verify(source) {
    const before = JSON.stringify(source);
    const result = exportPdm(source);
    assert.equal(JSON.stringify(source), before);
    const doc = new DOMParser({errorHandler: msg => assert.fail(msg)}).parseFromString(result.xml, 'text/xml');
    const nodes = Array.from(doc.getElementsByTagName('*'));
    const ids = new Map();
    for (const node of nodes.filter(n => n.hasAttribute('Id'))) {
        const id = node.getAttribute('Id');
        assert(!ids.has(id));
        ids.set(id, node.tagName);
    }
    for (const node of nodes.filter(n => n.hasAttribute('Ref'))) {
        assert.equal(ids.get(node.getAttribute('Ref')), node.tagName);
    }
    const count = tag => [...ids.values()].filter(v => v === 'o:' + tag).length;
    const physical = source.project.entities.filter(e => e.type === 'P');
    assert.equal(count('Table'), physical.length);
    assert.equal(count('TableSymbol'), physical.length);
    assert.equal(count('Column'), physical.flatMap(e => e.fields).length);
    assert.equal(count('ReferenceSymbol'), count('Reference'));
    assert.equal(count('ReferenceJoin'), count('Reference'));
    console.log(source.project.name, count('Table'), count('Column'), count('Reference'));
    return result;
}

for (const file of fs.readdirSync(__dirname + '/../src/lib/demo').filter(f => f.endsWith('.json'))) {
    const data = require('../src/lib/demo/' + file);
    const result = verify(data);
    if (file.startsWith('大学')) {
        assert.equal(result.references, 15);
        assert.equal(result.skippedEdges, 3);
    }
}
assert.throws(() => exportPdm({project: {entities: []}}), /物理表/);
const {xml} = verify({ project: { name: '销售 & 订单', entities: [
    {type: 'L', id: 'logic'},
    {type: 'P', id: 't', defKey: 'orders', schemaName: 'sales', fields: [
        {id: 'a', defKey: 'code', primaryKey: 1, dbDataType: 'VARCHAR(10)', dataLen: 10},
        {id: 'b', defKey: 'price', primaryKey: true, dbDataType: 'DECIMAL', dataLen: 12,
            numScale: 0, defaultValue: 0, intro: '金额 < 100 & 允许零\x01'},
    ], indexes: [{type: 'UNIQUE', defKey: 'uq', fields: [{fieldId: 'a'}]}]},
] } });
assert(xml.includes('金额 &lt; 100 &amp; 允许零</a:Comment>'));
assert(xml.includes('<a:DataType>DECIMAL(12,0)</a:DataType>'));
assert(xml.includes('<a:DefaultValue>0</a:DefaultValue>'));
assert(xml.includes('<a:Unique>1</a:Unique>'));
assert(!xml.includes('VARCHAR(10)(10)'));
assert.match(xml, /<c:Key.Columns>\s*<o:Column Ref="o\d+"\/>\s*<o:Column Ref="o\d+"\/>\s*<\/c:Key.Columns>/);
