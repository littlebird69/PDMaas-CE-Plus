const assert = require('node:assert/strict');
const {DOMParser} = require('@xmldom/xmldom');
const {visibleInCategory, initialDiagram} = require('../src/lib/modelVisibility');
const {importPdm, decodePdm} = require('../src/lib/importPdm');
const {exportPdm} = require('../src/lib/pdm');
const {parseDDL} = require('../src/lib/ddl');

const parse = xml => importPdm(xml, 'test', new DOMParser());
const ddl = parseDDL(`CREATE TABLE dm.parent (a int, b int, PRIMARY KEY (b,a));
CREATE TABLE dm.child (x int, y int, v DECIMAL(12,0) DEFAULT 0,
  FOREIGN KEY(x,y) REFERENCES dm.parent(b,a));
CREATE UNIQUE INDEX idx_v ON dm.child(v DESC);
COMMENT ON COLUMN dm.child.v IS '中文 & <字符>';`);
const xml = exportPdm(ddl).xml;
const {data, warnings} = parse(xml);
assert.deepEqual(warnings, []);
const p = data.project;
assert.equal(p.entities.length, 2);
assert.equal(p.entities[1].fields[2].intro, '中文 & <字符>');
assert.equal(p.entities[1].fields[2].numScale, 0);
assert.equal(p.entities[1].indexes[0].fields[0].fieldDefKey, 'V');
assert.equal(p.entities[1].indexes[0].fields[0].sortType, 'DESC');
assert.equal(exportPdm(data).references, 1);
assert.equal(p.categories[0].bindSchema, 1);
assert.equal([...p.entities,...p.diagrams].filter(n => visibleInCategory(p.categories[0],n)).length,3);
assert(!visibleInCategory(p.categories[0], {type:'L'}));
assert.equal(initialDiagram(p),p.diagrams[0].id);
delete p.homeCoverDiagram;
assert.equal(initialDiagram(p),p.diagrams[0].id);
const flat = xml.replace(/<o:RootObject[^>]*>[\s\S]*?<c:PhysicalDiagrams>/, '<c:PhysicalDiagrams>')
    .replace(/<\/o:Model>[\s\S]*?<\/o:RootObject>/,'');
assert.equal(parse(flat).data.project.entities.length, 2);
assert.equal(decodePdm(Buffer.from('\ufeff'+xml,'utf16le')),xml);
assert.throws(() => parse('<!DOCTYPE Model><Model/>'), /DTD/);
assert.throws(() => parse('<Model/>'), /物理表/);
console.log('Schema tree, default overview and PDM XML round trip passed');
