// 転送の決まり（リポジトリ直下の _redirects）のテスト。
// noteのプロフィールに貼る短いURL（/note）が、目印つきのCRM構築LPへ転送されるかを見る
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const TEXT = readFileSync(new URL('../../_redirects', import.meta.url), 'utf8');

// コメントと空行を除いて、[元のパス, 行き先, 状態コード] の配列にする
function rules(text) {
  return text.split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split(/\s+/));
}

test('/note は目印つきの /crm/ へ 302 で転送する', () => {
  const r = rules(TEXT).find(([from]) => from === '/note');
  assert.ok(r, '/note の行がない');
  const [, to, status] = r;
  assert.equal(status, '302');
  const u = new URL(to, 'https://ai.naus.co.jp');
  assert.equal(u.pathname, '/crm/');
  assert.equal(u.searchParams.get('utm_source'), 'note');
  // CRM のキャンペーンと1文字でも違うと、キャンペーンに結びつかない
  assert.equal(u.searchParams.get('utm_campaign'), 'note_crm');
  assert.equal(u.searchParams.get('utm_content'), 'profile');
});

test('どの行も「元のパス 行き先 状態コード」の3つで、元のパスが重ならない', () => {
  const rs = rules(TEXT);
  for (const r of rs) {
    assert.equal(r.length, 3, `形が違う行: ${r.join(' ')}`);
    assert.match(r[0], /^\//);
    assert.match(r[2], /^(301|302)$/);
  }
  const froms = rs.map(([from]) => from);
  assert.equal(new Set(froms).size, froms.length);
});

test('転送は、いまあるページのパスを横取りしない', () => {
  for (const [from] of rules(TEXT)) {
    assert.ok(!['/', '/crm', '/crm/', '/crm-doc', '/crm-doc/', '/partner-doc', '/partner-doc/', '/shigyo', '/shigyo/'].includes(from), `${from} は使っているページ`);
    assert.ok(!from.includes('*'), 'まとめて転送する行（*）は置かない');
  }
});
