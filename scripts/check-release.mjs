// prepack 三同闸：package.json / README / CHANGELOG 版本一致，且工具数=19。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const 根 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const 错 = []
const pkg = JSON.parse(fs.readFileSync(path.join(根, 'package.json'), 'utf8'))
const 版 = pkg.version
const README = fs.readFileSync(path.join(根, 'README.md'), 'utf8')
const CHANGELOG = fs.readFileSync(path.join(根, 'CHANGELOG.md'), 'utf8')
const 读版 = (README.match(/插件 v([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?)/) || [])[1] || '(未找到)'
const 踩版 = (CHANGELOG.match(/^## v([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?)/m) || [])[1] || '(未找到)'
if (读版 !== 版) 错.push('README 版本行 ' + 读版 + ' ≠ package.json ' + 版)
if (踩版 !== 版) 错.push('CHANGELOG 首条 ' + 踩版 + ' ≠ package.json ' + 版)
const 工具数 = (fs.readFileSync(path.join(根, 'index.js'), 'utf8').match(/name: 'pond_[a-z_]+'/g) || []).length
if (工具数 !== 19) 错.push('工具数 ' + 工具数 + ' ≠ 19')
if (错.length) { console.error('🛑 prepack 三同闸未过：\n' + 错.join('\n')); process.exit(1) }
console.log('✅ prepack 三同闸过：version ' + 版 + '／README／CHANGELOG 一致·工具数 19')
