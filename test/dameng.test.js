const assert = require('node:assert/strict');
const { readSchema, withConnection } = require('../src/lib/dameng');
const { exportPdm } = require('../src/lib/pdm');

async function test() {
    const rows = [
        ['Parent', null, 'A', 'INTEGER'],
        ['Parent', null, 'B', 'INTEGER'],
        ['Child', '明细', 'X', 'INTEGER'],
        ['Child', '明细', 'Y', 'INTEGER'],
        ['Child', '明细', 'Z', 'DECIMAL', 0, 22, 12, 2, 'N', '0', '金额'],
    ];
    const keys = [
        ['Parent', 'P', 'PK', 'B'], ['Parent', 'P', 'PK', 'A'],
        ['Child', 'R', 'FK', 'X', 'TEST', 'Parent', 'B'],
        ['Child', 'R', 'FK', 'Y', 'TEST', 'Parent', 'A'],
        ['Child', 'R', 'FK_OTHER', 'Y', 'OTHER', 'Parent', 'A'],
    ];
    const data = await readSchema(async (sql, params) => {
        assert.match(sql, /^SELECT /);
        assert.deepEqual(params, ['TEST']);
        if (sql.includes('SYS.ALL_TABLES')) return rows;
        if (sql.includes('SYS.ALL_CONSTRAINTS')) return keys;
        if (sql.includes('SYS.ALL_INDEXES')) return [['Child', 'IDX', 'UNIQUE', 'Z', 'DESC']];
        throw new Error('No access to identity metadata');
    }, 'TEST');
    assert.equal(data.warnings.length, 1);
    const result = exportPdm(data);
    assert.equal(result.references, 1);
    assert.equal(result.skippedEdges, 1);
    assert.equal(result.xml.match(/<o:ReferenceJoin Id/g).length, 2);
    assert(result.xml.includes('DECIMAL(12,2)'));
    assert(result.xml.includes('<a:Comment>金额</a:Comment>'));
    const settings = {host: 'localhost', port: '5236', user: 'mock', password: 'mock'};
    const {reverseModel} = require('../src/lib/reverseModel');
    data.connection = settings;
    const model = reverseModel(data);
    assert(!JSON.stringify(model.data).includes('"password":"mock"'));
    const restored = JSON.parse(JSON.stringify(model.data));
    const {project} = restored;
    assert.equal(project.categories[0].entityRefs.length, 2);
    assert.equal(project.diagrams[0].cellsData.length, 4);
    assert.equal(project.entities[1].indexes[0].fields[0].fieldId, project.entities[1].fields[2].id);
    assert.equal(exportPdm(restored).references, 1);
    assert.equal(exportPdm(restored).xml.match(/<o:ReferenceJoin Id/g).length, 2);
    project.diagrams[0].cellsData.pop();
    assert.equal(exportPdm(restored).references, 0);
    project.entities[0].fields[0].primaryKey = 0;
    assert.equal(exportPdm(restored).references, 0);
    let closed = false;
    const driver = {getConnection: async () => ({close: () => { closed = true; }})};
    await assert.rejects(withConnection(driver, settings, async () => { throw new Error('failed'); }), /failed/);
    assert(closed);
    console.log('DM catalog mapping, composite FK and connection cleanup passed');
}
test().catch(e => { console.error(e); process.exitCode = 1; });
