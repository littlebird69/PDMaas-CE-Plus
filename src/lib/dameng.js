// Only query catalog metadata. Credentials are passed separately from the address.
async function withConnection(driver, settings, work) {
    const { host, port, user, password } = settings;
    if (!/^[a-zA-Z0-9_.-]+$/.test(host) || !/^\d{1,5}$/.test(port)
        || +port < 1 || +port > 65535 || !user || !password) {
        throw new Error('请填写主机名或 IPv4 地址、有效端口、用户名和密码。');
    }
    const connection = await driver.getConnection({
        connectString: host + ':' + port, user, password, connectTimeout: 8000, socketTimeout: 60000,
    });
    try {
        const query = async (sql, params = []) => (await connection.execute(sql, params,
            { outFormat: driver.OUT_FORMAT_ARRAY, maxRows: 0 })).rows;
        return await work(query);
    } finally {
        await connection.close();
    }
}

const listSchemas = query => query(
    'SELECT OWNER, COUNT(*) FROM SYS.ALL_TABLES GROUP BY OWNER ORDER BY OWNER');

async function readSchema(query, schema) {
    const read = sql => query(sql, [schema]);
    const rows = await read(`SELECT t.TABLE_NAME, t.COMMENTS, c.COLUMN_NAME, c.DATA_TYPE,
        c.CHAR_LENGTH, c.DATA_LENGTH, c.DATA_PRECISION, c.DATA_SCALE, c.NULLABLE,
        c.DATA_DEFAULT, m.COMMENTS
        FROM SYS.ALL_TABLES a
        JOIN SYS.ALL_TAB_COLUMNS c ON c.OWNER=a.OWNER AND c.TABLE_NAME=a.TABLE_NAME
        JOIN SYS.ALL_TAB_COMMENTS t ON t.OWNER=a.OWNER AND t.TABLE_NAME=a.TABLE_NAME
        LEFT JOIN SYS.ALL_COL_COMMENTS m ON m.OWNER=c.OWNER AND m.TABLE_NAME=c.TABLE_NAME
            AND m.COLUMN_NAME=c.COLUMN_NAME
        WHERE a.OWNER=? ORDER BY a.TABLE_NAME, c.COLUMN_ID`);
    if (!rows.length) throw new Error('当前模式下没有可读取的表，请检查权限。');
    const tables = new Map();
    const warnings = [];
    for (const [name, intro, column, type, chars, bytes, precision, scale, nullable, value, note] of rows) {
        if (!tables.has(name)) tables.set(name, {
            id: name, defKey: name, type: 'P', schemaName: schema, intro, fields: [], indexes: [],
        });
        const numeric = /^(NUMBER|NUMERIC|DECIMAL|DEC)$/i.test(type);
        const sized = /^(N?VARCHAR2?|N?CHAR|CHARACTER|BINARY|VARBINARY|RAW)$/i.test(type);
        tables.get(name).fields.push({
            id: column, defKey: column, intro: note, dbDataType: type,
            dataLen: numeric ? precision : (sized ? chars || bytes : null),
            numScale: numeric ? scale : null, notNull: nullable === 'N', defaultValue: value,
        });
    }
    const fields = new Map([...tables].map(([name, t]) => [name, new Map(t.fields.map(f => [f.id, f]))]));
    try {
        const identity = await read(`SELECT o.OBJECT_NAME, c.NAME FROM SYS.ALL_OBJECTS o
            JOIN SYS.SYSCOLUMNS c ON c.ID=o.OBJECT_ID
            WHERE o.OWNER=? AND o.OBJECT_TYPE='TABLE' AND BITAND(c.INFO2, 1)=1`);
        for (const [table, col] of identity) {
            const f = fields.get(table)?.get(col);
            if (f) f.autoIncrement = true;
        }
    } catch {
        warnings.push('未能读取自增属性。');
    }
    const keys = await read(`SELECT k.TABLE_NAME, k.CONSTRAINT_TYPE, k.CONSTRAINT_NAME,
        f.COLUMN_NAME, p.OWNER, p.TABLE_NAME, p.COLUMN_NAME
        FROM SYS.ALL_CONSTRAINTS k
        JOIN SYS.ALL_CONS_COLUMNS f ON f.OWNER=k.OWNER AND f.CONSTRAINT_NAME=k.CONSTRAINT_NAME
        LEFT JOIN SYS.ALL_CONS_COLUMNS p ON p.OWNER=k.R_OWNER AND p.CONSTRAINT_NAME=k.R_CONSTRAINT_NAME
            AND p.POSITION=f.POSITION
        WHERE k.OWNER=? AND k.CONSTRAINT_TYPE IN ('P','R','U')
        ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME, f.POSITION`);
    const foreign = new Map();
    const indexes = new Map();
    function addIndex(name, table, unique, col, sortType) {
        if (!indexes.has(name)) {
            const index = { defKey: name, type: unique ? 'UNIQUE' : 'NORMAL', fields: [] };
            indexes.set(name, index);
            table.indexes.push(index);
        }
        indexes.get(name).fields.push({ fieldId: col, sortType });
    }
    for (const [name, kind, key, col, owner, parent, parentCol] of keys) {
        const table = tables.get(name);
        if (!table) continue;
        if (kind === 'P') {
            if (!table.primaryOrder) table.primaryOrder = [];
            table.primaryOrder.push(col);
            fields.get(name).get(col).primaryKey = true;
        } else if (kind === 'U') {
            addIndex(key, table, true, col, 'ASC');
        } else {
            if (!foreign.has(key)) foreign.set(key, {
                code: key, child: name, parent: owner === schema ? parent : null, pairs: [],
            });
            foreign.get(key).pairs.push([parentCol, col]);
        }
    }
    const indexRows = await read(`SELECT i.TABLE_NAME, i.INDEX_NAME, i.UNIQUENESS, c.COLUMN_NAME, c.DESCEND
        FROM SYS.ALL_INDEXES i JOIN SYS.ALL_IND_COLUMNS c
        ON i.OWNER=c.INDEX_OWNER AND i.INDEX_NAME=c.INDEX_NAME
        WHERE i.TABLE_OWNER=? AND i.GENERATED='N' ORDER BY i.INDEX_NAME, c.COLUMN_POSITION`);
    for (const [name, index, unique, col, order] of indexRows) {
        if (tables.has(name) && !foreign.has(index) && !tables.get(name).indexes.some(i =>
            i.defKey === index && i.fields.some(f => f.fieldId === col))) {
            addIndex(index, tables.get(name), unique === 'UNIQUE', col, order);
        }
    }
    return {
        profile: {project: {dbDialect: 'DaMeng'}},
        project: {name: schema, entities: [...tables.values()], foreignKeys: [...foreign.values()]},
        warnings,
    };
}

module.exports = {withConnection, listSchemas, readSchema};
