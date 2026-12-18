#!/usr/bin/env node
/**
 * Session Skills Saver
 * 
 * Saves skills/learnings acquired during a session to the Obsidian vault's Skills folder.
 * Run this at the end of each chat session to persist knowledge.
 * 
 * Usage: node save-session-skills.js "skill-name" "Description of what was learned"
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Configuration
const OBSIDIAN_VAULT_PATH = process.env.OBSIDIAN_VAULT_PATH || 
  'C:\\Users\\Doba\\ObsidianVault'; // Update this to your actual vault path

const SKILLS_FOLDER = path.join(OBSIDIAN_VAULT_PATH, 'Skills');
const INDEX_FILE = path.join(SKILLS_FOLDER, 'Index.md');

/**
 * Create a new skill note in the vault
 */
function createSkillNote(skillName, description, content = '') {
  const safeName = skillName.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const fileName = `${safeName}.md`;
  const filePath = path.join(SKILLS_FOLDER, fileName);
  
  const frontmatter = `---
name: ${skillName}
description: ${description}
tags: [skill, session-acquired]
---

`;
  
  const skillContent = frontmatter + content;
  
  // Write the skill file
  fs.writeFileSync(filePath, skillContent, 'utf8');
  console.log(`✅ Created skill: ${fileName}`);
  
  return { fileName, skillName, description };
}

/**
 * Update the Skills Index.md with the new skill
 */
function updateIndex(newSkill) {
  if (!fs.existsSync(INDEX_FILE)) {
    console.log('⚠️ Index.md not found, skipping index update');
    return;
  }
  
  let indexContent = fs.readFileSync(INDEX_FILE, 'utf8');
  
  // Check if skill already exists in index
  const skillLink = `[[Skills/${newSkill.fileName.replace('.md', '')}]]`;
  if (indexContent.includes(skillLink)) {
    console.log('ℹ️ Skill already in index, skipping');
    return;
  }
  
  // Find the Index table and add new row
  const tableMarker = '| Skill | What it does | Source (working copy) | Vault note |';
  const tableEndMarker = '| --- | --- | --- | --- |';
  
  const tableIndex = indexContent.indexOf(tableMarker);
  if (tableIndex === -1) {
    console.log('⚠️ Could not find index table, skipping index update');
    return;
  }
  
  // Find the end of the table (after the separator line)
  const separatorIndex = indexContent.indexOf(tableEndMarker, tableIndex);
  if (separatorIndex === -1) {
    console.log('⚠️ Could not find table separator, skipping index update');
    return;
  }
  
  // Insert new row after the separator
  const insertPos = separatorIndex + tableEndMarker.length;
  const newRow = `\n| ${newSkill.skillName} | ${newSkill.description} | Session-acquired (chat session) | ${skillLink} |`;
  
  indexContent = indexContent.slice(0, insertPos) + newRow + indexContent.slice(insertPos);
  
  // Also add to Recent Changes
  const now = new Date().toISOString().split('T')[0];
  const recentChangesMarker = '## Recent Changes';
  const recentIndex = indexContent.indexOf(recentChangesMarker);
  if (recentIndex !== -1) {
    const changeEntry = `\n- **${now}** — Added session-acquired skill: **${newSkill.skillName}** — ${newSkill.description}`;
    const nextSectionIndex = indexContent.indexOf('\n## ', recentIndex + recentChangesMarker.length);
    const insertPos2 = nextSectionIndex !== -1 ? nextSectionIndex : indexContent.length;
    indexContent = indexContent.slice(0, insertPos2) + changeEntry + indexContent.slice(insertPos2);
  }
  
  fs.writeFileSync(INDEX_FILE, indexContent, 'utf8');
  console.log('✅ Updated Skills/Index.md');
}

/**
 * Main function
 */
function main() {
  const args = process.argv.slice(2);
  
  if (args.length < 2) {
    console.log('Usage: node save-session-skills.js "skill-name" "description" [content-file]');
    console.log('Example: node save-session-skills.js "webrtc-screen-off" "Handling screen-off WebRTC on Android"');
    console.log('If content-file is provided, it will be used as the skill body content');
    process.exit(1);
  }
  
  const [skillName, description] = args;
  let content = '';
  
  if (args[2]) {
    const contentPath = path.resolve(args[2]);
    if (fs.existsSync(contentPath)) {
      content = fs.readFileSync(contentPath, 'utf8');
    } else {
      content = args[2];
    }
  }
  
  // Ensure skills folder exists
  if (!fs.existsSync(SKILLS_FOLDER)) {
    fs.mkdirSync(SKILLS_FOLDER, { recursive: true });
  }
  
  const newSkill = createSkillNote(skillName, description, content);
  updateIndex(newSkill);
  
  console.log('\n✅ Session skill saved to Obsidian vault!');
  console.log(`   Skill: ${newSkill.skillName}`);
  console.log(`   File: ${newSkill.fileName}`);
}

main();