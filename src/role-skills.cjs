'use strict';
const path = require('node:path');
const { readDefinition } = require('./skills.cjs');

const roles = {
  admin:['plan-cards'],
  reviewer:['verify-acceptance'],
  'текст':['edit-copy'],
  'код':['verify-code'],
  'изображения':['image-direction','image-review'],
  'контекст':['grill-me'],
  '3d':['blender-cli','blender-volume','blender-mesh-check','unity-cli-minionhub'],
  fx:['fx-preview','unity-cli-minionhub']
};
const definitions = new Map();
function roleSkills(agent) {
  const names = ['admin','reviewer'].includes(agent.role) ? roles[agent.role] :
    (agent.tags||[]).flatMap(tag=>Object.hasOwn(roles,tag.toLowerCase()) ? roles[tag.toLowerCase()] : []);
  return [...new Set(names)].map(name=>{
    if (!definitions.has(name)) definitions.set(name, {
      id:'role-'+name, ...readDefinition(path.join(__dirname,'skills',name,'SKILL.md'))
    });
    return definitions.get(name);
  });
}
function assigned(agent, custom = []) {
  if (!agent || agent.enabled===false || agent.useRoleSkills===false) return [];
  return roleSkills(agent).filter(s=>!custom.some(c=>c.name===s.name));
}
module.exports = { roleSkills, assigned };
