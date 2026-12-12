const fs = require('node:fs');
const path = require('node:path');

const MAX_SAVE_LENGTH = 50_000_000;

function validSave(json) {
  if (typeof json !== 'string' || json.length > MAX_SAVE_LENGTH) return false;
  try {
    const state = JSON.parse(json);
    return Number.isInteger(state?.version) && Number.isFinite(state.t) &&
      typeof state.net?.devices === 'object' && state.net.devices !== null &&
      Array.isArray(state.employees) && Array.isArray(state.incidents) &&
      Array.isArray(state.tasks) && !!state.tutorial?.flags;
  } catch {
    return false;
  }
}

function readValid(file) {
  try {
    const json = fs.readFileSync(file, 'utf8');
    return validSave(json) ? json : null;
  } catch {
    return null;
  }
}

function replaceFile(file, content) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, content, 'utf8');
  fs.renameSync(temp, file);
}

function createSaveStore(dir, legacyDir) {
  const file = path.join(dir, 'autosave.json');
  const backup = path.join(dir, 'autosave.backup.json');

  if (legacyDir && !fs.existsSync(file) && !fs.existsSync(backup)) {
    const previous = [file, backup].map((destination) => ({
      destination,
      source: path.join(legacyDir, path.basename(destination)),
    })).filter(({ source }) => readValid(source) !== null);

    for (const { source, destination } of previous) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
      } catch (error) {
        if (error.code !== 'EEXIST') console.error('Could not import the previous save:', error.message);
      }
    }
  }

  return {
    file,
    read(fromBackup = false) {
      return fromBackup ? readValid(backup) : readValid(file);
    },
    write(json, preserveBackup = false) {
      if (!validSave(json)) return false;
      const previous = readValid(file);
      if (previous === json) return true;
      try {
        fs.mkdirSync(dir, { recursive: true });
        // Recovery may reject a primary save that passes the store's format check.
        if (!preserveBackup && previous !== null) replaceFile(backup, previous);
        replaceFile(file, json);
        return true;
      } catch {
        return false;
      }
    },
  };
}

module.exports = { createSaveStore };
