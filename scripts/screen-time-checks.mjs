import {expect} from '@playwright/test';
import assert from 'node:assert/strict';

// Begin with a saved question. The live check exercises a full minute of real foreground time.
export async function checkScreenTime(parent,child,current,advance){
  const panel=parent.getByRole('region',{name:'每日使用时长',exact:true});
  const q=(await current()).state.question;
  assert(q);
  await panel.getByLabel('启用每日限时').check();
  await panel.getByLabel('每天可用（分钟）').fill('1');
  await panel.getByRole('button',{name:'保存限时'}).click();
  await expect(child.locator('.child-time-display')).toContainText('今日剩余',{timeout:20000});
  if(advance)await advance();
  await expect(child.locator('.time-finish .quiz-options')).toBeVisible({timeout:85000});
  await expect(child.locator('.child-time-display')).toContainText('收尾剩余');
  await child.reload();
  await expect(child.locator('.time-finish .quiz-options')).toBeVisible({timeout:20000});
  const options=child.locator('.quiz-options button');
  await options.nth(q.options.findIndex(o=>o.id!==q.correctOptionId)).click();
  await expect(child.locator('.word-explanation')).toBeVisible();
  await options.nth(q.options.findIndex(o=>o.id===q.correctOptionId)).click();
  await expect(child.locator('.child-rest-page')).toContainText('今天的使用时间到了');
  const count=(await current()).state.daily.questions;
  await parent.setViewportSize({width:390,height:844});
  await panel.getByRole('button',{name:'加 5 分钟',exact:true}).click();
  await expect(child.locator('.child-time-display')).toContainText('今日剩余',{timeout:20000});
  assert.equal((await current()).state.daily.questions,count);
  assert.equal((await current()).state.screenTime.extraMinutes,5);
  assert(await parent.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await panel.getByLabel('启用每日限时').uncheck();
  await panel.getByRole('button',{name:'保存限时'}).click();
  await expect(child.locator('.child-time-display')).toHaveCount(0,{timeout:20000});
}
