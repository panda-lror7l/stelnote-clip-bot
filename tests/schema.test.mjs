import test from "node:test";
import assert from "node:assert/strict";
import { commandDefinitions } from "../src/commands.js";

// 디스코드가 받아 주는 이름 규칙과 길이 제한을 미리 확인한다.
// 여기서 걸리면 토큰을 넣은 뒤 명령어 등록이 조용히 실패한다.
const NAME = /^[-_\p{L}\p{N}\p{sc=Deva}\p{sc=Thai}]{1,32}$/u;
const OPTION_TYPES = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

function checkOption(option, path) {
  assert.match(option.name, NAME, `${path}.name`);
  assert.equal(option.name, option.name.toLowerCase(), `${path}.name 은 소문자`);
  assert.ok(option.description.length >= 1 && option.description.length <= 100, `${path}.description`);
  assert.ok(OPTION_TYPES.has(option.type), `${path}.type`);
  if (option.choices) {
    assert.ok(option.choices.length <= 25, `${path}.choices`);
    for (const choice of option.choices) {
      assert.ok(choice.name.length >= 1 && choice.name.length <= 100, `${path}.choice.name`);
      assert.ok(String(choice.value).length <= 100, `${path}.choice.value`);
    }
    assert.equal(new Set(option.choices.map((c) => String(c.value))).size, option.choices.length, `${path} 중복 선택지`);
  }
  if (option.type === 4) {
    if (option.min_value != null) assert.ok(Number.isInteger(option.min_value));
    if (option.max_value != null) assert.ok(Number.isInteger(option.max_value));
  }
  if (option.type === 7 && option.channel_types) {
    for (const type of option.channel_types) assert.ok(Number.isInteger(type));
  }
  if (option.options) for (const child of option.options) checkOption(child, `${path}.${child.name}`);
}

test("슬래시 커맨드가 디스코드 규칙을 지킨다", () => {
  for (const command of commandDefinitions()) {
    assert.match(command.name, NAME);
    assert.equal(command.name, command.name.toLowerCase());
    assert.ok(command.description.length >= 1 && command.description.length <= 100);
    const names = new Set();
    for (const option of command.options || []) {
      checkOption(option, `${command.name}.${option.name}`);
      assert.equal(names.has(option.name), false, `옵션 이름 중복 ${option.name}`);
      names.add(option.name);
    }
  }
});
