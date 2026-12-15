import React, {useEffect, useRef, useState} from 'react';
import {Button, Modal} from 'components';
import {ipcRenderer} from 'electron';
import {exportPdm} from '../../../lib/pdm';
import {reverseModel} from '../../../lib/reverseModel';
import {saveFile} from '../../../lib/file';

const inputs = [
    ['host', '主机地址', 'IP 地址或主机名'],
    ['port', '端口', '5236'],
    ['user', '用户名', '建议使用只读账号'],
    ['password', '密码', '仅用于本次连接'],
];
const row = {display: 'grid', gridTemplateColumns: '85px 1fr', alignItems: 'center', marginBottom: 12};
const control = {width: '100%', minWidth: 0, boxSizing: 'border-box', height: 32, padding: '0 9px',
    color: 'inherit', background: 'inherit', border: '1px solid #aab4c5', borderRadius: 4};

export default function DamengExport({_close, open}) {
    const [settings, setSettings] = useState({host: '', port: '5236', user: '', password: ''});
    const [schemas, setSchemas] = useState([]);
    const [format, setFormat] = useState('pdm');
    const [schema, setSchema] = useState('');
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const active = useRef(true);
    useEffect(() => () => { active.current = false; }, []);
    const run = async (exporting) => {
        if (busy || (exporting && !schema)) return;
        setError('');
        setBusy(exporting ? '正在读取表结构…' : '正在连接…');
        try {
            const response = await ipcRenderer.invoke('dameng:metadata', settings, exporting ? schema : null);
            if (!active.current) return;
            if (response.error) throw new Error(response.error);
            if (!exporting) {
                const items = response.result;
                if (!items.length) throw new Error('没有可访问的表，请检查账号权限。');
                setSchemas(items);
                setSchema(items.find(([owner]) => owner === settings.user.toUpperCase())?.[0] || '');
                return;
            }
            const data = response.result;
            if (!active.current) return;
            const file = schema.replace(/[\\/:*?"<>|]/g, '_') + '.' + format;
            setBusy('请选择保存位置…');
            if (format === 'pdma') {
                const model = reverseModel(data);
                const {filePath} = await saveFile(JSON.stringify(model.data, null, 2),
                    [{name: 'PDMaas', extensions: ['pdma']}], {defaultPath: file});
                if (!active.current) return;
                _close();
                await open(filePath);
                if (model.warnings.length) Modal.info({title: '导入提示', message: model.warnings.join(' ')});
                return;
            }
            const result = exportPdm(data);
            await saveFile(result.xml, [{name: 'PowerDesigner', extensions: ['pdm']}], {defaultPath: file});
            if (!active.current) return;
            const notes = [...data.warnings];
            if (result.skippedEdges) notes.push(`跳过 ${result.skippedEdges} 条跨模式或无法匹配主键的外键。`);
            if (result.skippedIndexes) notes.push(`跳过 ${result.skippedIndexes} 个无法匹配字段的索引。`);
            notes.push('如 PowerDesigner 提示选择 DBMS，请加载达梦数据库定义。');
            _close();
            Modal.info({title: `已导出 ${result.tables} 张表、${result.references} 条外键`, message: notes.join(' ')});
        } catch (err) {
            if (active.current && err.message) {
                const msg = settings.password ? err.message.split(settings.password).join('***') : err.message;
                setError(msg.slice(0, 220));
            }
        } finally {
            if (active.current) setBusy('');
        }
    };
    return <div style={{padding: '6px 20px 10px', fontSize: 14}}>
      <div style={{marginBottom: 16}}>只读取表结构，不读取业务数据。连接密码不会保存。</div>
      {inputs.map(([key, label, placeholder]) => <label key={key} style={row}>
        <span>{label}</span>
        <input style={control} autoComplete="off" disabled={!!busy}
          type={key === 'password' ? 'password' : 'text'} placeholder={placeholder}
          value={settings[key]} onChange={event => {
              setSettings({...settings, [key]: event.target.value});
              setSchema('');
              setSchemas([]);
              setError('');
          }}/>
      </label>)}
      <label style={row}>
        <span>数据库模式</span>
        <select style={control} value={schema} disabled={!!busy || !schemas.length}
          onChange={event => setSchema(event.target.value)}>
          <option value="">{schemas.length ? '请选择模式' : '连接后选择模式'}</option>
          {schemas.map(([name, count]) => <option key={name} value={name}>{name}（{count} 张表）</option>)}
        </select>
      </label>
      <label style={row}>
        <span>生成格式</span>
        <select style={control} value={format} disabled={!!busy} onChange={event => setFormat(event.target.value)}>
          <option value="pdm">PowerDesigner 模型 (.pdm)</option>
          <option value="pdma">可编辑的 PDMaas 项目 (.pdma)</option>
        </select>
      </label>
      <div role="status" style={{minHeight: 24, fontSize: 13, overflowWrap: 'anywhere',
          color: error ? '#d44538' : 'inherit'}}>{error || busy || '导出所选模式中的全部表、字段、主键、索引及模式内外键。'}</div>
      <div style={{display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 12}}>
        <Button onClick={_close}>取消</Button>
        <Button type={schemas.length ? 'default' : 'primary'} onClick={() => run(false)}>连接并读取模式</Button>
        {!!schemas.length && <Button type="primary" onClick={() => run(true)}
          style={{opacity: schema ? 1 : 0.5}}>{format === 'pdma' ? '保存并打开' : '导出 PDM'}</Button>}
      </div>
    </div>;
}
