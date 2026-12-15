const assert = require('node:assert/strict');
const {parseDDL} = require('../src/lib/ddl');
const {reverseModel} = require('../src/lib/reverseModel');
const {exportPdm} = require('../src/lib/pdm');

const sql = `
-- 先建子表，后建父表
CREATE TABLE "销售"."明细" (
  ID BIGINT IDENTITY(1,1) PRIMARY KEY,
  PARENT_A INT NOT NULL, PARENT_B INT,
  PRICE DECIMAL(12,0) DEFAULT 0,
  REMARK VARCHAR(200) DEFAULT 'don''t;--, /* */',
  created TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "销售"."订单" (a INT, b INT, CONSTRAINT PK_ORD PRIMARY KEY(b,a));
ALTER TABLE "销售"."明细" ADD CONSTRAINT fk_order FOREIGN KEY (PARENT_B,PARENT_A)
 REFERENCES "销售"."订单"(b,a);
COMMENT ON TABLE "销售"."明细" IS '订单 & 明细';
COMMENT ON COLUMN "销售"."明细".price IS '金额(元),含税';
CREATE UNIQUE INDEX "销售"."按单" ON "销售"."明细"(parent_b DESC, parent_a ASC);
DROP TABLE "销售"."订单";
`;
const parsed = parseDDL(sql, 'DaMeng', '销售库');
assert.equal(parsed.warnings.length, 2);
assert.match(parsed.warnings.join(' '), /DROP/);
assert.match(parsed.warnings.join(' '), /自增/);
const [child, parent] = parsed.project.entities;
assert.equal(child.schemaName, '销售');
assert.equal(child.intro, '订单 & 明细');
assert.equal(child.fields[0].autoIncrement, true);
assert.equal(child.fields[3].intro, '金额(元),含税');
assert.equal(child.fields[3].numScale, 0);
assert.equal(child.fields[4].defaultValue, "'don''t;--, /* */'");
assert.equal(child.indexes[0].fields[0].sortType, 'DESC');
assert.equal(child.indexes[0].type, 'UNIQUE');
assert.deepEqual(parent.primaryOrder, ['B','A']);
assert.deepEqual(parsed.project.foreignKeys[0].pairs, [['B','PARENT_B'],['A','PARENT_A']]);
const project = reverseModel(parsed).data;
assert.equal(project.project.categories[0].defKey, '销售');
const result = exportPdm(JSON.parse(JSON.stringify(project)));
assert.equal(result.references, 1);
assert.equal(result.skippedEdges, 0);
assert(result.xml.includes('DECIMAL(12,0)'));
assert(result.xml.includes('订单 &amp; 明细'));
const mysql = parseDDL("CREATE TABLE IF NOT EXISTS \`person\` (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(25) COMMENT '姓名', UNIQUE KEY uq(name), boss INT REFERENCES person(id)) ENGINE=InnoDB COMMENT='人员';", 'MySQL');
assert.equal(mysql.project.entities[0].intro, '人员');
assert.equal(mysql.project.entities[0].fields[1].intro, '姓名');
assert.equal(mysql.project.foreignKeys.length, 1);
assert.equal(mysql.project.entities[0].indexes.length, 1);
const mixed = parseDDL('CREATE TABLE a.t (id INT); CREATE TABLE b.t (id INT); CREATE TABLE a.t(id INT); SELECT 1;');
assert.equal(mixed.warnings.length, 2);
assert.equal(reverseModel(mixed).data.project.categories.length, 2);
assert.equal(parseDDL('CREATE TABLE t (x INT, x INT);').project.entities.length, 0);
assert.equal(parseDDL('CREATE TABLE t (id INT, FOREIGN KEY(id) REFERENCES missing(id));').warnings.length, 1);
assert.throws(() => parseDDL("CREATE TABLE t(x TEXT DEFAULT 'oops);"), /引号/);
assert.throws(() => parseDDL('CREATE TABLE t (x INT;'), /括号/);
console.log('DDL preview, dialects, mixed schemas, composite FK and PDM round trip passed');
