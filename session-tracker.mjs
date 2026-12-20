#!/usr/bin/env node
/**
 * Session Tracker - Track skills/learnings during a session
 * 
 * This module can be imported and used during a session to record
 * learnings, then saved all at once at the end.
 * Writes directly to Obsidian vault at C:\Users\Doba\ObsidianVault
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SESSION_LOG_FILE = path.join(__dirname, '.session-skills.json');
const OBSIDIAN_VAULT_PATH = 'C:\\Users\\Doba\\Documents\\Obsidian Vault';
const SKILLS_FOLDER = path.join(OBSIDIAN_VAULT_PATH, 'Skills');

/**
 * Session skill entry
 */
class SessionSkill {
  constructor(name, description, category = 'general', content = '', tags = []) {
    this.name = name;
    this.description = description;
    this.category = category;
    this.content = content;
    this.tags = ['skill', 'session-acquired', category, ...tags];
    this.timestamp = new Date().toISOString();
  }
}

/**
 * Load existing session log
 */
function loadSessionLog() {
  if (fs.existsSync(SESSION_LOG_FILE)) {
    return JSON.parse(fs.readFileSync(SESSION_LOG_FILE, 'utf8'));
  }
  return { skills: [], sessionStart: new Date().toISOString() };
}

/**
 * Save session log
 */
function saveSessionLog(log) {
  fs.writeFileSync(SESSION_LOG_FILE, JSON.stringify(log, null, 2), 'utf8');
}

/**
 * Add a skill to the current session
 */
export function trackSkill(name, description, category = 'general', content = '', tags = []) {
  const log = loadSessionLog();
  const skill = new SessionSkill(name, description, category, content, tags);
  log.skills.push(skill);
  saveSessionLog(log);
  console.log(`📝 Tracked: ${name} (${category})`);
  return skill;
}

/**
 * List skills tracked in current session
 */
export function listTrackedSkills() {
  const log = loadSessionLog();
  if (log.skills.length === 0) {
    console.log('No skills tracked this session yet.');
    return [];
  }
  
  console.log('\n📋 Skills tracked this session:');
  log.skills.forEach((skill, i) => {
    console.log(`  ${i + 1}. ${skill.name} [${skill.category}] - ${skill.description}`);
  });
  return log.skills;
}

/**
 * Save all tracked skills to Obsidian vault
 */
export function saveSessionSkills() {
  const log = loadSessionLog();
  
  if (log.skills.length === 0) {
    console.log('No skills to save.');
    return;
  }
  
  // Ensure skills folder exists
  if (!fs.existsSync(SKILLS_FOLDER)) {
    fs.mkdirSync(SKILLS_FOLDER, { recursive: true });
    console.log(`📁 Created skills folder: ${SKILLS_FOLDER}`);
  }
  
  const INDEX_FILE = path.join(SKILLS_FOLDER, 'Index.md');
  let indexContent = '';
  if (fs.existsSync(INDEX_FILE)) {
    indexContent = fs.readFileSync(INDEX_FILE, 'utf8');
  }
  
  const now = new Date().toISOString().split('T')[0];
  let hasIndexUpdates = false;
  
  for (const skill of log.skills) {
    const safeName = skill.name.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const fileName = `${safeName}.md`;
    const filePath = path.join(SKILLS_FOLDER, fileName);
    
    // Create skill note (never overwrite an existing note — curated skill
    // mirrors live here; session notes only fill gaps)
    if (fs.existsSync(filePath)) {
      console.log(`⏭️  Skipped (note already exists): ${fileName}`);
      continue;
    }
    const frontmatter = `---
name: ${skill.name}
description: ${skill.description}
tags: ${JSON.stringify(skill.tags)}
date: ${skill.timestamp}
---

`;
    
    const skillContent = frontmatter + skill.content;
    fs.writeFileSync(filePath, skillContent, 'utf8');
    console.log(`✅ Created: ${fileName}`);
    
    // Update index if needed
    const skillLink = `[[Skills/${safeName}]]`;
    if (indexContent && !indexContent.includes(skillLink)) {
      // Find table separator
      const tableEndMarker = '| --- | --- | --- | --- |';
      const separatorIndex = indexContent.indexOf(tableEndMarker);
      if (separatorIndex !== -1) {
        const insertPos = separatorIndex + tableEndMarker.length;
        const newRow = `\n| ${skill.name} | ${skill.description} | Session-acquired (${now}) | ${skillLink} |`;
        indexContent = indexContent.slice(0, insertPos) + newRow + indexContent.slice(insertPos);
        hasIndexUpdates = true;
      }
    }
  }
  
  // Update Recent Changes in index
  if (indexContent) {
    const recentChangesMarker = '## Recent Changes';
    const recentIndex = indexContent.indexOf(recentChangesMarker);
    if (recentIndex !== -1) {
      const changeEntry = `\n- **${now}** — Saved ${log.skills.length} session-acquired skill(s): ${log.skills.map(s => s.name).join(', ')}`;
      const nextSectionIndex = indexContent.indexOf('\n## ', recentIndex + recentChangesMarker.length);
      const insertPos = nextSectionIndex !== -1 ? nextSectionIndex : indexContent.length;
      indexContent = indexContent.slice(0, insertPos) + changeEntry + indexContent.slice(insertPos);
      hasIndexUpdates = true;
    }
    
    if (hasIndexUpdates) {
      fs.writeFileSync(INDEX_FILE, indexContent, 'utf8');
      console.log('✅ Updated Skills/Index.md');
    }
  }
  
  // Clear session log after successful save
  fs.writeFileSync(SESSION_LOG_FILE, JSON.stringify({ skills: [], sessionStart: new Date().toISOString() }, null, 2), 'utf8');
  console.log('\n🎉 All session skills saved to Obsidian vault!');
  console.log(`   Total skills saved: ${log.skills.length}`);
}

/**
 * Clear current session log
 */
export function clearSessionLog() {
  fs.writeFileSync(SESSION_LOG_FILE, JSON.stringify({ skills: [], sessionStart: new Date().toISOString() }, null, 2), 'utf8');
  console.log('🗑️ Session log cleared');
}

/**
 * Show session summary
 */
export function showSessionSummary() {
  const log = loadSessionLog();
  console.log('\n📊 Session Summary:');
  console.log(`   Started: ${log.sessionStart}`);
  console.log(`   Skills tracked: ${log.skills.length}`);
  if (log.skills.length > 0) {
    const categories = [...new Set(log.skills.map(s => s.category))];
    console.log(`   Categories: ${categories.join(', ')}`);
  }
}

// CLI interface
const isMainModule = import.meta.url === `file://${process.argv[1]}` || 
  import.meta.url.endsWith('/session-tracker.mjs') ||
  process.argv[1]?.endsWith('session-tracker.mjs');
if (isMainModule) {
  const args = process.argv.slice(2);
  const command = args[0];
  
  switch (command) {
    case 'add':
      if (args.length < 3) {
        console.log('Usage: node session-tracker.mjs add "name" "description" [category] [content]');
        process.exit(1);
      }
      trackSkill(args[1], args[2], args[3] || 'general', args[4] || '');
      break;
      
    case 'list':
      listTrackedSkills();
      break;
      
    case 'save':
      saveSessionSkills();
      break;
      
    case 'clear':
      clearSessionLog();
      break;
      
    case 'summary':
      showSessionSummary();
      break;
      
    default:
      console.log('Session Tracker - Track skills during a session');
      console.log('');
      console.log('Commands:');
      console.log('  add "name" "description" [category] [content]  - Track a new skill');
      console.log('  list                                            - List tracked skills');
      console.log('  save                                            - Save all to Obsidian');
      console.log('  clear                                           - Clear session log');
      console.log('  summary                                         - Show session summary');
  }
}