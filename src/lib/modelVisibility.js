// Ungrouped schema categories contain actual tables and diagrams, not folder nodes.
function visibleInCategory(category, item) {
    if (category.bindSchema !== 1) return true;
    if (category.classifyType === 'NONE') return item.type === 'P';
    return item.value === 'physicEntityNode' ||
        (item.value === 'diagramNode' && item.children?.some(node => node.type === 'P'));
}

function initialDiagram(project) {
    if (project.homeCoverDiagram !== undefined) return project.homeCoverDiagram;
    const [only, other] = project.diagrams || [];
    if (!other && only?.type === 'P' && only.defKey === 'Overview' &&
        only.defName === '物理模型总览' && project.entities?.some(t => Array.isArray(t.primaryOrder))) {
        return only.id;
    }
    return null;
}
module.exports = {visibleInCategory, initialDiagram};
