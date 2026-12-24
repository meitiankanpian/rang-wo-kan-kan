// 通用 HTML 规则求值器：支持 || 降级回退与 cssSelector@attr 语法（与主工程 Rust source_engine::eval_rule 对齐）
import type { CheerioAPI, Cheerio } from 'cheerio'
import type { AnyNode } from 'domhandler'

/**
 * 在指定 DOM 节点范围内执行规则表达式（支持 `a@href||b@href` 多候选降级）
 */
export function evalRule($: CheerioAPI, scope: Cheerio<AnyNode>, rule: string): string {
  const trimmed = rule.trim()
  if (!trimmed) return ''

  for (const candidate of trimmed.split('||')) {
    const c = candidate.trim()
    if (!c) continue
    const val = evalSingleRule($, scope, c)
    if (val) return val
  }
  return ''
}

/**
 * 执行单条 `selector@attr` 规则（缺省 `@attr` 时默认取文本；selector 为空时作用于当前节点）
 */
function evalSingleRule($: CheerioAPI, scope: Cheerio<AnyNode>, rule: string): string {
  const lastAt = rule.lastIndexOf('@')
  const selPart = lastAt >= 0 ? rule.slice(0, lastAt).trim() : rule.trim()
  const attrPart = lastAt >= 0 ? rule.slice(lastAt + 1).trim() : 'text'

  let target: Cheerio<AnyNode>
  if (!selPart) {
    target = scope
  } else {
    try {
      target = scope.find(selPart).first()
    } catch {
      return ''
    }
  }

  if (!target.length) return ''

  if (!attrPart || attrPart === 'text') {
    return target.text().trim()
  }
  if (attrPart === 'html') {
    return (target.html() || '').trim()
  }
  return (target.attr(attrPart) || '').trim()
}
