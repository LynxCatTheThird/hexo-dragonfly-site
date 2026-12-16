// SPDX-License-Identifier: Apache-2.0
// 站点零依赖短链接生成器，替代长期停更的 hexo-abbrlink。
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { createRequire } = require('node:module')

// 通过 hexo 自身依赖解析 hexo-front-matter，兼容严格 pnpm 与 npm。
const hexoRequire = createRequire(require.resolve('hexo/package.json'))
const front = hexoRequire('hexo-front-matter')

// 标准 CRC-16/IBM，兼容历史 alg: crc16 配置。
function crc16 (input) {
  const buf = Buffer.from(String(input || ''), 'utf8')
  let crc = 0
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]
    for (let j = 0; j < 8; j++) {
      crc = (crc & 1) ? ((crc >>> 1) ^ 0xa001) : (crc >>> 1)
    }
  }
  return crc >>> 0
}

function computeHash (title, alg) {
  const text = String(title || '')
  if (alg === 'crc32') {
    return zlib.crc32(Buffer.from(text, 'utf8')) >>> 0
  }
  return crc16(text)
}

function formatAbbrlink (num, rep) {
  const unsigned = num >>> 0
  return rep === 'hex' ? unsigned.toString(16) : String(unsigned)
}

function allocateUnique (initialNum, rep, usedSet) {
  let current = initialNum >>> 0
  let formatted = formatAbbrlink(current, rep)
  while (usedSet.has(formatted)) {
    current = (current + 1) >>> 0
    formatted = formatAbbrlink(current, rep)
  }
  usedSet.add(formatted)
  return formatted
}

function createAbbrlinkHandler () {
  const usedIds = new Set()

  const seedUsedIds = hexo => {
    usedIds.clear()
    const postsDir = path.join(hexo.source_dir, '_posts')
    if (!fs.existsSync(postsDir)) return
    const walk = dir => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full)
        } else if (entry.isFile() && /\.(?:md|markdown)$/i.test(entry.name)) {
          try {
            const parsed = front.parse(fs.readFileSync(full, 'utf8'))
            if (parsed.abbrlink !== undefined && parsed.abbrlink !== null && String(parsed.abbrlink).trim()) {
              usedIds.add(String(parsed.abbrlink).trim())
            }
          } catch {}
        }
      }
    }
    walk(postsDir)
  }

  const filter = function abbrlinkFilter (data) {
    const config = this.config.abbrlink || {}
    const drafts = Boolean(config.drafts)
    if (!drafts && !this.config.render_drafts && data.source?.startsWith('_drafts/')) {
      return data
    }
    if (data.layout !== 'post') return data

    const existing = data.abbrlink !== undefined && data.abbrlink !== null ? String(data.abbrlink).trim() : ''
    if (existing && !config.force) {
      usedIds.add(existing)
      return data
    }

    const alg = config.alg || 'crc16'
    const rep = config.rep || 'dec'
    const abbrlink = allocateUnique(computeHash(data.title, alg), rep, usedIds)
    data.abbrlink = abbrlink

    if (data.full_source && fs.existsSync(data.full_source) && !/\.org$/i.test(data.source || '')) {
      const raw = data.raw ?? fs.readFileSync(data.full_source, 'utf8')
      const tmpPost = front.parse(raw)
      tmpPost.abbrlink = abbrlink

      if (config.auto_title && !tmpPost.title && data.source) {
        tmpPost.title = path.basename(data.source, path.extname(data.source))
      }
      if (config.auto_date && !tmpPost.date && data.date && typeof data.date.format === 'function') {
        tmpPost.date = data.date.format('YYYY-MM-DD HH:mm:ss')
      }
      if (config.auto_category?.enable && config.auto_category?.over_write && data.source) {
        const parts = data.source.split('/')
        const dirCount = parts.length - 2
        const depth = config.auto_category.depth || 3
        if (dirCount <= 0 || depth === 0) {
          tmpPost.categories = this.config.default_category
        } else {
          const nextCategories = parts.slice(1, 1 + Math.min(depth, dirCount))
          const prevCategories = Array.isArray(tmpPost.categories) ? tmpPost.categories : []
          if (prevCategories.join('\0') !== nextCategories.join('\0')) {
            tmpPost.categories = nextCategories
          }
        }
      }

      fs.writeFileSync(data.full_source, '---\n' + front.stringify(tmpPost), 'utf8')
    }

    this.log?.info?.(`Generated abbrlink [${abbrlink}] for [${data.source}]`)
    return data
  }

  return { filter, seedUsedIds, usedIds }
}

if (typeof hexo !== 'undefined' && hexo?.extend?.filter) {
  const handler = createAbbrlinkHandler()
  hexo.on('ready', () => handler.seedUsedIds(hexo))
  hexo.extend.filter.register('before_generate', () => handler.seedUsedIds(hexo), 1)
  hexo.extend.filter.register('before_post_render', handler.filter, 15)
}

module.exports = {
  allocateUnique,
  computeHash,
  crc16,
  createAbbrlinkHandler,
  formatAbbrlink
}
