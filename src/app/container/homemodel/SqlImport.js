import React, {useState} from 'react';
import {Button, Message, Modal} from 'components';
import {openFile, saveFile} from '../../../lib/file';
import {parseDDL} from '../../../lib/ddl';
import {reverseModel} from '../../../lib/reverseModel';
import {exportPdm} from '../../../lib/pdm';

const sample = `CREATE TABLE CUSTOMER (
  ID BIGINT PRIMARY KEY,
  NAME VARCHAR(80) NOT NULL
);
CREATE TABLE ORDERS (
  ID BIGINT PRIMARY KEY,
  CUSTOMER_ID BIGINT NOT NULL,
  TOTAL DECIMAL(12,2) DEFAULT 0,
  CONSTRAINT FK_CUSTOMER FOREIGN KEY (CUSTOMER_ID) REFERENCES CUSTOMER(ID)
);
COMMENT ON COLUMN ORDERS.TOTAL IS '订单金额';`;

export default function SqlImport({_close, open}) {
    const [sql, setSql] = useState('');
    const [dialect, setDialect] = useState('DaMeng');
    const [name, setName] = useState('SQL 导入');
    const [preview, setPreview] = useState(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const change = (setter, value) => {
        setter(value);
        setPreview(null);
        setError('');
    };
    const load = async () => {
        try {
            const buffer = await openFile([{name: 'SQL', extensions: ['sql', 'ddl', 'txt']}]);
            const text = new TextDecoder('utf-8', {fatal: true}).decode(buffer);
            change(setSql, text);
        } catch (e) {
            if (e) setError('读取失败，请检查文件是否为 UTF-8 文本。');
        }
    };
    const parse = () => {
        setError('');
        try {
            if (!sql.trim()) throw new Error('请先粘贴建表语句或打开 SQL 文件。');
            const parsed = parseDDL(sql, dialect, name.trim());
            setPreview(parsed);
            if (!parsed.project.entities.length) setError('未识别到可导入的表，请检查 CREATE TABLE 语句。');
        } catch (e) {
            setPreview(null);
            setError(e.message);
        }
    };
    const save = async (pdm) => {
        if (busy || !preview?.project.entities.length) return;
        if (!name.trim()) {
            setError('请填写项目名称。');
            return;
        }
        setBusy(true);
        setError('');
        try {
            const data = {...preview, project: {...preview.project, name: name.trim()}};
            const ext = pdm ? 'pdm' : 'pdma';
            const body = pdm ? exportPdm(data).xml : JSON.stringify(reverseModel(data).data, null, 2);
            const {filePath} = await saveFile(body, [{name: pdm ? 'PowerDesigner' : 'PDMaas', extensions: [ext]}],
                {defaultPath: name.trim().replace(/[\\/:*?"<>|]/g, '_') + '.' + ext});
            _close();
            if (pdm) Message.success({title: '已导出 PDM 模型'});
            else open(filePath).catch(e => Modal.error({title: '项目已保存，打开失败', message: e.message}));
        } catch (e) {
            if (e?.message) setError(e.message);
        } finally {
            setBusy(false);
        }
    };
    const tables = preview?.project.entities || [];
    return <div className="sql-import">
      <div className="sql-import-row">
        <label>项目名称 <input value={name} onChange={e => setName(e.target.value)}/></label>
        <label>数据库 <select value={dialect} onChange={e => change(setDialect, e.target.value)}>
          <option value="DaMeng">达梦</option><option value="MySQL">MySQL</option>
          <option value="Oracle">Oracle</option>
        </select></label>
        <span style={{flex: 1}}/>
        {!sql && <Button onClick={() => change(setSql, sample)}>填入示例</Button>}
        <Button onClick={load}>打开 SQL 文件</Button>
      </div>
      <div className="sql-import-body">
        <textarea value={sql} spellCheck={false} aria-label="建表 SQL"
          placeholder="粘贴 CREATE TABLE 语句，多条语句请使用分号分隔。"
          onChange={e => change(setSql, e.target.value)}/>
        <div className="sql-import-preview">
          {!preview ? <div>点击「解析预览」检查表、字段和外键。仅在本机解析，不会执行 SQL。</div> :
          <React.Fragment>
            <strong>{tables.length} 张表 · {tables.reduce((n, t) => n + t.fields.length, 0)} 个字段 · {preview.project.foreignKeys.length} 条外键</strong>
            {preview.warnings.length > 0 && <details open>
              <summary>有 {preview.warnings.length} 项未导入，请核对</summary>
              {preview.warnings.map((w, i) => <div key={i}>{w}</div>)}
            </details>}
            {tables.map(t => <details key={t.id}>
              <summary>{[t.schemaName,t.defKey].filter(Boolean).join('.')}（{t.fields.length}）</summary>
              {t.fields.map(f => <div key={f.id}>{f.defKey} · {f.dbDataType}
                {f.dataLen != null && ('(' + [f.dataLen, f.numScale].filter(v => v != null).join(',') + ')')}
                {f.primaryKey && ' · 主键'}</div>)}
            </details>)}
          </React.Fragment>}
        </div>
      </div>
      <div role="status" style={{color: '#c13c27', minHeight: 22}}>{error}</div>
      <div className="sql-import-row" style={{justifyContent: 'flex-end'}}>
        <Button onClick={_close}>取消</Button>
        <Button type={tables.length ? 'default' : 'primary'} onClick={parse}>解析预览</Button>
        {!!tables.length && <Button onClick={() => save(true)}>导出 PDM</Button>}
        {!!tables.length && <Button type="primary" onClick={() => save(false)}>保存并打开项目</Button>}
      </div>
    </div>;
}
