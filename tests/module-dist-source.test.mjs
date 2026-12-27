import test from 'node:test'
import assert from 'node:assert/strict'
import { MODULE_PRIMARY_SOURCE_IDS, MODULE_SOURCE_IDS, moduleSourceForRemote } from '../utils/moduleStore.js'

test('模块分发源包含新仓与旧仓回退', () => {
  assert.deepEqual(MODULE_PRIMARY_SOURCE_IDS, ['github', 'gitee', 'gitcode'])
  assert.deepEqual(MODULE_SOURCE_IDS, [
    'github', 'gitee', 'gitcode',
    'github_legacy', 'gitee_legacy', 'gitcode_legacy',
  ])
  assert.equal(moduleSourceForRemote('https://github.com/cchanlan/xhh-TL.git'), 'github')
  assert.equal(moduleSourceForRemote('https://gitcode.com/ccxhan/xhh-TL.git'), 'gitcode')
  assert.equal(moduleSourceForRemote('https://gitee.com/longhengmu/xhh-TL.git'), 'gitee')
})
