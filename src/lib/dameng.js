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


// Electron's crypto build does not provide DES-CFB for older DM servers.
// Keep the provider scoped to a short-lived Node process and credentials on IPC only.
const path = require('path');
const fs = require('fs');
const {spawn, execFile} = require('child_process');
const probe = require('util').promisify(execFile);

async function findNode(dir, env) {
    const name = process.platform === 'win32' ? 'node.exe' : 'node';
    const candidates = new Set();
    try {
        candidates.add(fs.readFileSync(path.join(dir, 'node.path'), 'utf8').trim());
    } catch (err) {
        if (err.code !== 'ENOENT') throw err;
    }
    // Finder doesn't normally inherit the user's shell PATH.
    const bins = (process.env.PATH || '').split(path.delimiter);
    if (process.platform !== 'win32') {
        bins.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
        const versions = path.join(require('os').homedir(), '.nvm/versions/node');
        if (fs.existsSync(versions)) {
            fs.readdirSync(versions).filter(v => /^v\d+\.\d+\.\d+$/.test(v))
                .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))
                .forEach(v => bins.push(path.join(versions, v, 'bin')));
        }
    }
    bins.forEach(bin => candidates.add(path.join(bin, name)));
    for (const file of candidates) {
        if (!path.isAbsolute(file) || path.resolve(file) === path.resolve(dir, name)
            || !fs.existsSync(file)) continue;
        try {
            await probe(file, ['--openssl-legacy-provider', '-e', `
                const ciphers = require('crypto').getCiphers();
                if (+process.versions.node.split('.')[0] < 22 ||
                    !['des-cfb', 'aes-256-cfb'].every(c => ciphers.includes(c))) process.exit(1);
            `], {env, timeout: 4000, windowsHide: true});
            return file;
        } catch {
            // A recorded path can become invalid after a Node upgrade.
        }
    }
    throw new Error('找不到兼容的本机 Node.js，请安装 Node.js 22 或 24 并重新运行达梦驱动安装脚本。');
}

async function runMetadata(dir, settings, schema) {
    const worker = __filename.replace(/([/\\])app\.asar([/\\])/, '$1app.asar.unpacked$2');
    if (!fs.existsSync(path.join(dir, 'node_modules/dmdb/index.js'))) {
        throw new Error('本机未安装达梦驱动。请运行安装包内「达梦驱动/install.command」后重试。');
    }
    const env = {HOME: process.env.HOME, LANG: process.env.LANG || 'en_US.UTF-8',
        SystemRoot: process.env.SystemRoot};
    const runtime = await findNode(dir, env);
    return new Promise((resolve, reject) => {
        const child = spawn(runtime, ['--openssl-legacy-provider', worker], {
            cwd: dir, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
            env,
        });
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error('读取达梦元数据超时，请检查连接或缩小查询范围。'));
        }, 180000);
        child.once('message', response => {
            clearTimeout(timer);
            resolve(response);
        });
        child.once('error', () => {
            clearTimeout(timer);
            reject(new Error('达梦驱动进程启动失败，请重新安装本地驱动。'));
        });
        child.once('exit', () => {
            clearTimeout(timer);
            reject(new Error('达梦驱动进程意外退出，请检查本地 Node.js 安装。'));
        });
        child.send({settings, schema}, err => {
            if (err) child.kill();
        });
    });
}

if (require.main === module && process.send) {
    process.once('disconnect', () => process.exit(0));
    process.once('message', async ({settings, schema}) => {
        let response;
        try {
            const driver = require(path.join(process.cwd(), 'node_modules/dmdb'));
            const result = await withConnection(driver, {...settings, host: settings.host.trim(),
                port: settings.port.trim()}, schema ? query => readSchema(query, schema) : listSchemas);
            response = {result};
        } catch (err) {
            const message = String(err.message || '数据库连接失败');
            response = {error: settings.password ? message.split(settings.password).join('***') : message};
        }
        process.send(response, () => process.disconnect());
    });
}

module.exports = {withConnection, listSchemas, readSchema, runMetadata};
