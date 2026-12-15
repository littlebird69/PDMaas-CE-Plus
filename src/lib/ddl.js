// Local DDL reader. Tokens retain quoted values and nested groups; no SQL is executed.
function tokenize(sql, mysql) {
    const statements = [];
    let line = 1;
    let tokens = [];
    const stack = [];
    const parts = /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|[\w$\u0080-\uffff]+|./g;
    let m;
    while ((m = parts.exec(sql))) {
        const raw = m[0];
        const start = line;
        line += (raw.match(/\n/g) || []).length;
        if (/^\s|^--|^\/\*/.test(raw)) continue;
        if (raw === '/' && sql[parts.lastIndex] === '*') throw new Error(`第 ${line} 行块注释未结束`);
        if (raw === '(') {
            stack.push(tokens);
            tokens = [];
        } else if (raw === ')') {
            if (!stack.length) throw new Error(`第 ${line} 行括号不匹配`);
            const items = tokens;
            tokens = stack.pop();
            tokens.push({key: '()', items, raw: '(' + render(items) + ')', line});
        } else if (raw === ';') {
            if (stack.length) throw new Error(`第 ${line} 行括号未闭合`);
            if (tokens.length) statements.push(tokens);
            tokens = [];
        } else {
            const quote = /^['"`]/.test(raw) ? raw[0] : '';
            if (quote && raw.length === 1) throw new Error(`第 ${start} 行引号未闭合`);
            const value = quote ? raw.slice(1, -1).split(quote + quote).join(quote)
                : (mysql ? raw : raw.toUpperCase());
            tokens.push({raw, value, key: quote ? '' : raw.toUpperCase(), line: start});
        }
    }
    if (stack.length) throw new Error('SQL 括号未闭合');
    if (tokens.length) statements.push(tokens);
    return statements;
}

function render(items) {
    return items.map((t, i) => {
        const spaced = i && !['()', '.', ','].includes(t.key) && !['.', '-', '+'].includes(items[i-1].key);
        return (spaced ? ' ' : '') + t.raw;
    }).join('');
}

function split(items) {
    const result = [[]];
    items.forEach(t => {
        if (t.key === ',') result.push([]);
        else result[result.length - 1].push(t);
    });
    return result;
}

class Reader {
    constructor(tokens) {
        this.tokens = tokens;
        this.pos = 0;
    }
    get token() { return this.tokens[this.pos]; }
    get key() { return this.token?.key; }
    take(key) {
        if (this.key !== key) return false;
        this.pos += 1;
        return true;
    }
    expect(key) {
        if (!this.take(key)) throw new Error('缺少 ' + key);
    }
    name() {
        const token = this.token;
        if (!token?.value || !/^[\w$\u0080-\uffff"`]/.test(token.raw)) throw new Error('缺少标识符');
        this.pos += 1;
        return token.value;
    }
    path() {
        const names = [this.name()];
        while (this.take('.')) names.push(this.name());
        return names;
    }
    string() {
        if (this.token?.raw[0] !== "'") throw new Error('缺少注释文本');
        return this.tokens[this.pos++].value;
    }
    list() {
        const group = this.token;
        this.expect('()');
        return split(group.items);
    }
    columns() {
        return this.list().map(items => {
            const col = new Reader(items);
            const fieldId = col.name();
            const sortType = col.take('DESC') ? 'DESC' : 'ASC';
            if (sortType === 'ASC') col.take('ASC');
            if (col.token) throw new Error('不支持索引表达式或前缀长度');
            return {fieldId, sortType};
        });
    }
}

const tableId = path => JSON.stringify(path);
const modifiers = new Set(['NULL','NOT','DEFAULT','PRIMARY','UNIQUE','COMMENT','IDENTITY',
    'AUTO_INCREMENT','REFERENCES','CHECK','CONSTRAINT','GENERATED','COLLATE','ON']);

function parseDDL(sql, dialect = 'DaMeng', name = 'SQL 导入') {
    const tables = new Map();
    const warnings = [];
    const deferred = [];
    const links = [];
    const warn = (line, msg) => warnings.push(`第 ${line} 行：${msg}`);
    function find(path) {
        const table = tables.get(tableId(path));
        if (!table) throw new Error('未找到表 ' + path.join('.'));
        return table;
    }
    function field(table, code) {
        const f = table.fields.find(item => item.id === code);
        if (!f) throw new Error(`${table.defKey} 缺少字段 ${code}`);
        return f;
    }
    function primary(table, cols) {
        if (table.primaryOrder.length) throw new Error('重复的主键');
        if (new Set(cols).size !== cols.length) throw new Error('主键字段重复');
        const fields = cols.map(c => field(table, c));
        fields.forEach(f => { f.primaryKey = true; f.notNull = true; });
        table.primaryOrder = cols;
    }
    function index(table, code, unique, cols) {
        cols.forEach(c => field(table, c.fieldId));
        const defKey = code || 'IDX_' + table.defKey + '_' + (table.indexes.length + 1);
        if (table.indexes.some(i => i.defKey === defKey)) throw new Error('重复索引 ' + defKey);
        table.indexes.push({defKey, type: unique ? 'UNIQUE' : 'NORMAL', fields: cols});
    }
    function reference(table, r, code, child, line) {
        const path = r.path();
        if (path.length === 1 && table.schemaName) path.unshift(table.schemaName);
        const cols = r.key === '()' ? r.columns().map(c => c.fieldId) : null;
        links.push({table, code, child, path, cols, line});
    }
    function constraint(table, r, line) {
        let code = r.take('CONSTRAINT') ? r.name() : '';
        if (r.take('PRIMARY')) {
            r.expect('KEY');
            primary(table, r.columns().map(c => c.fieldId));
        } else if (r.take('FOREIGN')) {
            r.expect('KEY');
            if (r.key !== '()') code = r.name();
            const cols = r.columns().map(c => c.fieldId);
            r.expect('REFERENCES');
            reference(table, r, code, cols, line);
        } else {
            const unique = r.take('UNIQUE');
            if (!r.take('KEY') && !r.take('INDEX') && !unique) throw new Error('不支持的约束 ' + r.key);
            if (r.key !== '()') code = r.name();
            index(table, code, unique, r.columns());
        }
        if (r.token) warn(line, '未导入约束附加选项 ' + r.token.raw);
    }
    function column(table, r, line) {
        const id = r.name();
        if (table.fields.some(f => f.id === id)) throw new Error('重复字段 ' + id);
        const start = r.pos;
        while (r.token && !modifiers.has(r.key)) r.pos += 1;
        if (start === r.pos) throw new Error('缺少字段类型 ' + id);
        const type = r.tokens.slice(start, r.pos);
        const size = type[type.length - 1];
        const f = {id, defKey: id};
        if (type.length > 1 && size.items && /^\d+(,\s*\d+)?$/.test(render(size.items))) {
            [f.dataLen, f.numScale] = render(size.items).split(',').map(Number);
            type.pop();
        }
        f.dbDataType = type.length === 1 && type[0].key ? type[0].key : render(type);
        table.fields.push(f);
        let code;
        while (r.token) {
            if (r.take('NOT')) { r.expect('NULL'); f.notNull = true; }
            else if (r.take('NULL')) f.notNull = false;
            else if (r.take('PRIMARY')) { r.expect('KEY'); primary(table, [id]); }
            else if (r.take('CONSTRAINT')) code = r.name();
            else if (r.take('UNIQUE')) { r.take('KEY'); index(table, code, true, [{fieldId: id}]); }
            else if (r.take('COMMENT')) f.intro = r.string();
            else if (r.take('IDENTITY') || r.take('AUTO_INCREMENT')) {
                f.autoIncrement = true;
                if (r.take('()')) warn(line, '仅保留自增标记，不保留起始值和步长');
            } else if (r.take('DEFAULT')) {
                if (!r.token) throw new Error('缺少默认值');
                const first = r.pos++;
                while (r.token && !modifiers.has(r.key)) r.pos += 1;
                f.defaultValue = render(r.tokens.slice(first, r.pos));
            } else if (r.take('REFERENCES')) reference(table, r, code, [id], line);
            else {
                warn(line, `${id} 未导入字段选项 ${r.token.raw} 及后续内容`);
                break;
            }
        }
    }
    function create(r, line) {
        if (r.take('IF')) { r.expect('NOT'); r.expect('EXISTS'); }
        const path = r.path();
        if (path.length > 2) throw new Error('仅支持模式名和表名');
        const id = tableId(path);
        if (tables.has(id)) throw new Error('重复表 ' + path.join('.'));
        const table = {id, defKey: path[path.length - 1], schemaName: path.length === 2 ? path[0] : '',
            fields: [], indexes: [], primaryOrder: [], type: 'P'};
        const pending = [];
        for (const part of r.list()) {
            const item = new Reader(part);
            if (['PRIMARY','UNIQUE','KEY','FOREIGN','CONSTRAINT','INDEX','CHECK'].includes(item.key)) {
                pending.push(item);
            } else column(table, item, item.token?.line || line);
        }
        if (!table.fields.length) throw new Error('没有字段');
        while (r.token) {
            if (r.take('COMMENT')) { r.take('='); table.intro = r.string(); }
            else {
                warn(r.token.line, '未导入表存储选项 ' + r.token.raw);
                while (r.token && r.key !== 'COMMENT') r.pos += 1;
            }
        }
        tables.set(id, table);
        pending.forEach(item => deferred.push([item.token.line, () => constraint(table, item, item.token.line)]));
    }
    const attempt = (line, fn) => {
        try { fn(); } catch (err) { warn(line, err.message); }
    };
    for (const tokens of tokenize(sql.replace(/^\uFEFF/, ''), dialect === 'MySQL')) {
        const r = new Reader(tokens);
        const line = r.token.line;
        attempt(line, () => {
            if (r.take('CREATE')) {
                if (r.take('TABLE')) return create(r, line);
                const unique = r.take('UNIQUE');
                r.expect('INDEX');
                const code = r.path().pop();
                r.expect('ON');
                const path = r.path();
                const columns = r.columns();
                if (r.token) throw new Error('不支持索引附加条件 ' + r.token.raw);
                deferred.push([line, () => index(find(path), code, unique, columns)]);
            } else if (r.take('ALTER')) {
                r.expect('TABLE');
                const path = r.path();
                r.expect('ADD');
                deferred.push([line, () => constraint(find(path), r, line)]);
            } else if (r.take('COMMENT')) {
                r.expect('ON');
                const isColumn = r.take('COLUMN');
                if (!isColumn) r.expect('TABLE');
                const path = r.path();
                const col = isColumn && path.pop();
                r.expect('IS');
                const comment = r.string();
                deferred.push([line, () => {
                    const t = find(path);
                    const target = col ? field(t, col) : t;
                    target.intro = comment;
                }]);
            } else warn(line, '已跳过语句 ' + r.token.raw);
        });
    }
    deferred.forEach(([line, fn]) => attempt(line, fn));
    const foreignKeys = [];
    for (const {table, code, child, path, cols, line} of links) {
        if (tables.get(table.id) !== table) continue;
        attempt(line, () => {
            const parent = find(path);
            const keys = cols || parent.primaryOrder;
            if (child.length !== keys.length || keys.length !== parent.primaryOrder.length ||
                keys.some((k, i) => k !== parent.primaryOrder[i])) throw new Error('外键未匹配完整主键');
            child.forEach(c => field(table, c));
            const key = code || 'FK_' + table.defKey + '_' + (foreignKeys.length + 1);
            if (foreignKeys.some(f => f.child === table.id && f.code === key)) throw new Error('重复外键 ' + key);
            foreignKeys.push({code: key, parent: parent.id, child: table.id, pairs: keys.map((k, i) => [k, child[i]])});
        });
    }
    return {profile: {project: {dbDialect: dialect}}, warnings,
        project: {name, entities: [...tables.values()], foreignKeys}};
}

module.exports = {parseDDL};
