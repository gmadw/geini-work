import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const home = mkdtempSync(path.join(tmpdir(), 'geini-home-'))
process.env.GEINI_HOME = home
process.env.GEINI_CONFIG_FILE = path.join(home, 'config.json')

export const TEST_HOME = home