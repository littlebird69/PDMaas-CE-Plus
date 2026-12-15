import React from 'react';
import {Message, Modal, openDrawer, openModal } from 'components';
import {saveFile} from '../../../../lib/file';
import {exportPdm} from '../../../../lib/pdm';
import FromModelFile from './FromModelFile';
import ExportDDL from './ExportDDL';
import ExportWord from './ExportWord';
import {MODAL_ID} from '../menu/tool';
import ExportHtml from './ExportHtml';
import ExportProject from './ExportProject';
import ExportMarkDown from './ExportMarkDown';

async function savePdm(dataSource) {
    try {
        const result = exportPdm(dataSource);
        const name = (dataSource.project.name || 'PDMaas').replace(/[\\/:*?"<>|]/g, '_');
        await saveFile(result.xml, [{name: 'PowerDesigner', extensions: ['pdm']}],
            {defaultPath: name + '.pdm'});
        const title = `已导出 ${result.tables} 张物理表、${result.references} 条外键关系`;
        const notes = [];
        if (result.skippedEdges) notes.push(`${result.skippedEdges} 条连线无法匹配单列主键，已跳过。`);
        if (result.skippedIndexes) notes.push(`${result.skippedIndexes} 个索引缺少有效字段，已跳过。`);
        if (!result.bound) notes.push('请在 PowerDesigner 中选择对应的 DBMS 定义。');
        if (notes.length) Modal.info({title, message: notes.join(' ')});
        else Message.success({title});
    } catch (error) {
        // saveFile rejects with an empty Error when the native dialog is cancelled.
        if (error.message) Modal.error({title: 'PDM 导出失败', message: error.message});
    }
}

export const hardwareDropClick = (m, hardwareRef, getCurrentDataSource, defaultTreeData,
                                  onRefresh, treeData, getCurrentStandard) => {
    let Com, drawer, title;
    const onCancel = () => {
        drawer.close();
    };
    switch (m.key) {
        case 'exportPDM':
            return savePdm(getCurrentDataSource());
        case 'exportProject':
            Com = ExportProject;
            title = '导出并下载项目文件-请您选择导出内容';
            break;
        case 'fromEZDML':
        case 'fromPDManer':
        case 'fromPDManerEE':
            Com = FromModelFile;
            title = '从模型文件读取';
            break;
        case 'exportDDL':
            Com = ExportDDL;
            title = '导出DDL';
            break;
        case 'exportWORD':
            Com = ExportWord;
            title = '导出WORD';
            break;
        case 'exportHtml':
            Com = ExportHtml;
            title = '导出HTML';
            break;
        case 'exportMarkDown':
            Com = ExportMarkDown;
            title = '导出Markdown';
            break;
        default:
            break;
    }
    if(m.key === 'exportWORD' || m.key === 'exportProject' || m.key === 'exportHtml' || m.key === 'exportMarkDown') {
        openModal(<Com
          getCurrentDataSource={getCurrentDataSource}
          getCurrentStandard={getCurrentStandard}
          treeData={treeData}
        />, {
            id: MODAL_ID,
            bodyStyle: {
                width: '60%',
            },
            title: title,
        });
    } else {
        drawer = openDrawer(<Com
          ref={hardwareRef}
          getCurrentStandard={getCurrentStandard}
          getCurrentDataSource={getCurrentDataSource}
          close={onCancel}
          defaultTreeData={defaultTreeData}
          defaultActive={m.key}
          onRefresh={onRefresh}
          treeData={treeData}
        />, {
            title: title || m.name,
            maskClosable: false,
            closeable: false,
            placement: 'right',
            width: '90%',
        });
    }

};

