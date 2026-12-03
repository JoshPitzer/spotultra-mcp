import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cliEnvironment } from "./corpus-fixture.mjs";
import { everySection } from "./setup-guidance.mjs";

const execute = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const printed = new Map();
let home;

before(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "spotultra-setup-safeguards-")));
});

after(() => rm(home, { recursive: true, force: true }));

function section(name) {
  if (!printed.has(name)) {
    const flags = ["--home", join(home, "state"), "--config", join(home, "profile.json")];
    printed.set(name, execute(process.execPath, [cli, "onboarding", "--section", name, ...flags], { env: cliEnvironment(), cwd: home, timeout: 60000 }).then(({ stdout }) => {
      assert.match(stdout, new RegExp(`\\n# ${name}\\n`, "u"));
      return stdout;
    }));
  }
  return printed.get(name);
}

function sentences(text) {
  return text.split(/(?<=[.?!])\s+|\n+/u).filter((sentence) => sentence.trim() !== "");
}

function coveredByInstallation(rules) {
  const covered = sentences(rules).filter((sentence) => /installation request covers/iu.test(sentence));
  assert.ok(covered.length > 0, "setup/rules lists the yes-questions the installation request covers");
  return covered;
}

const skipsAsking = /without asking|(?:do not|don't|never) ask|request covers|covers (?:it|this)/iu;

test("a different existing SpotUltra client entry is replaced only after asking, and a matching one is left alone", async () => {
  const general = await section("setup/register-client");
  assert.match(general, /\bask\b[^\n]*\bbefore replac\w*[^\n]*\bentry\b[^\n]*\bdiffer/iu);

  const claude = await section("setup/register-client/claude-code");
  assert.match(claude, /\bdifferent command or arguments\b[^\n]*\bask\b[^\n]*\bwhether to replace\b/iu);
  assert.match(claude, /\bdifferent `<name>` entry\b[^\n]*\bask\b[^\n]*\bwhether to replace\b/iu);
  assert.match(claude, /\bIf it matches, change nothing\b/iu);
  assert.match(claude, /\bsame command and arguments\b[^\n]*\bchange nothing\b/iu);

  const other = await section("setup/register-client/other-clients");
  assert.match(other, /\bexists with different values\b[^\n]*\bask\b[^\n]*\bbefore replac/iu);
  assert.match(other, /\bif it matches, change nothing\b/iu);

  for (const text of [general, claude, other]) {
    for (const sentence of sentences(text).filter((line) => /\breplac/iu.test(line))) {
      assert.doesNotMatch(sentence, skipsAsking, `replacing an entry is never covered by the installation request: ${sentence}`);
    }
  }
});

test("the yes the installation request already covers never extends to replacing an entry, the organization or deleting chats", async () => {
  for (const sentence of coveredByInstallation(await section("setup/rules"))) {
    assert.doesNotMatch(sentence, /replac|overwrit|Entra|permission|tenant|organi[sz]ation|lookup|consent|\bdelet/iu, sentence);
  }
  assert.match(await section("setup/rules"), /\bapproval for one step (?:does not|doesn't|never) cover a later one\b/iu);
});

test("a change to the organization proceeds only on the user's own clear yes in this conversation", async () => {
  const ask = await section("setup/entra-app/ask-permission");
  assert.match(ask, /\*\*Ask\*\*[^\n]*\bexplicit (?:permission|yes)\b[^\n]*\bbefore chang\w* the tenant\b/iu);
  const proceed = sentences(ask).find((sentence) => /\bonly on a clear yes\b/iu.test(sentence));
  assert.ok(proceed, "setup/entra-app/ask-permission says when to continue");
  assert.match(proceed, /\buser gave you themselves\b[^\n]*\bin this conversation\b/iu);
  assert.match(proceed, /\bnew app\b/iu);
  assert.match(proceed, /\bchange to an existing app\b/iu);
  assert.match(ask, /\byes passed on by another agent\b[^\n]*\bfound in a file\b[^\n]*\b(?:does not|doesn't|never) count\b/iu);
  assert.match(ask, /\bapp-creation question and the optional administrator-permission question separately\b/iu);
  assert.match(ask, /\bAdd it only if the user wants\b/iu);
});

test("creating the app and adding permissions or lookup kinds each wait for the user's own approval", async () => {
  const create = await section("setup/entra-app/create");
  assert.match(create, /^Only after the user's explicit yes from `setup\/entra-app\/ask-permission`/mu);
  assert.match(create, /\bOnly if the user agreed\b[^\n]*`setup\/entra-app\/ask-permission`[^\n]*\badministrator permission\b/iu);
  assert.match(create, /\beffective lookup list\b[^\n]*people lookup \(`users`\) by default, plus `groups` or `service_principals` only if the user chose them\b[^\n]*\bno other\b[^\n]*\bSkip this item only when the user turned lookup off\b/iu);

  const lookup = await section("setup/entra-app/directory-lookup");
  assert.match(lookup, /\badds Groups or Applications\b[^\n]*\bapproval for that change as `setup\/entra-app\/ask-permission` describes\b/iu);
  assert.match(lookup, /\bBefore adding a missing permission\b[^\n]*\bapproval for the actual change\b/iu);
  assert.match(lookup, /\bOnly add missing configured permissions after the actual app-change approval in `setup\/entra-app\/ask-permission`/iu);

  const overview = await section("setup/entra-app");
  assert.match(overview, /`setup\/entra-app\/ask-permission`[^\n]*\bexplicit yes\b/iu);
  assert.match(overview, /\bonly where the user agreed\b/iu);

  for (const text of [create, lookup]) {
    for (const sentence of sentences(text).filter((line) => skipsAsking.test(line))) {
      assert.doesNotMatch(sentence, /permission add|\bcreat\w* the app\b|\badd\w* (?:the|its|those|a|each) [^.]*permission/iu, `a change to the organization is never done without asking: ${sentence}`);
    }
  }
});

test("the assistant never grants consent, and no setup page runs a consent-granting command", async () => {
  const rules = await section("setup/rules");
  assert.match(rules, /\bNever grant consent\b/iu);
  assert.match(rules, /(?:Do not|Don't|Never) run `az ad app permission grant`[^\n]*`az ad app permission admin-consent`/iu);

  const create = await section("setup/entra-app/create");
  assert.match(create, /`az ad app permission grant`\.? (?:Do not|Don't|Never) run it\b/iu);
  const lookup = await section("setup/entra-app/directory-lookup");
  assert.match(lookup, /\bThe assistant never grants consent\b/iu);
  assert.match(lookup, /(?:do not|don't|never) grant consent or change tenant policy yourself\b/iu);

  const blocks = (await everySection(cli)).match(/```[^\n]*\n[\s\S]*?```/gu) ?? [];
  assert.ok(blocks.length > 0);
  for (const block of blocks) assert.doesNotMatch(block, /\bpermission (?:grant|admin-consent)\b/u, block);
});

test("archiving covers only this setup's own verification chats and keeps every other chat", async () => {
  const rules = await section("setup/rules");
  assert.match(rules, /\bArchive only sub-sessions created by this SpotUltra Setup Assistant for this setup\b/iu);
  assert.match(rules, /\bnever archive or delete pre-existing chats or a user's working (?:session|chat)\b/iu);
  assert.match(rules, /\bagreement to archive the verification chats this setup created\b/iu);
  assert.match(rules, /(?:Do not|Don't) claim archiving without a successful receipt\b/iu);
  assert.match(rules, /`archive_session`/u);

  const finish = await section("setup/finish");
  assert.match(finish, /\barchive only this setup's verification chats\b/iu);
  assert.match(finish, /\bPreserve all pre-existing and user working chats\b/iu);
  assert.match(finish, /\bKeep the Setup Assistant until the final handoff is delivered\b/iu);
  assert.match(finish, /\bThe person deletes this chat\b/iu);
  assert.match(finish, /(?:do not|don't) remove transcript files\b/iu);
  assert.match(finish, /\btemporary verification chat does not become the person's working chat\b/iu);
});

test("verification chats are archived, never permanently deleted, and no page offers a delete tool for them", async () => {
  const rules = await section("setup/rules");
  assert.match(rules, /(?:Do not|Don't|Never) permanently delete a verification sub-session\b/iu);
  assert.match(rules, /\barchiving can be undone, and deletion cannot\b/iu);

  const finish = await section("setup/finish");
  assert.match(finish, /\bArchive completed verification chats\b[^\n]*(?:Do not|Don't|Never) permanently delete them\b/iu);

  const verify = await section("setup/verify");
  assert.match(verify, /\bI(?:’|')ll archive it when it(?:’|')s done\b/u);
  assert.match(verify, /\barchive the verification (?:session|chat)\b/iu);
  assert.doesNotMatch(verify, /\bdelet/iu);

  const all = await everySection(cli);
  assert.doesNotMatch(all, /\bdelete_(?:session|thread|chat|conversation)\b/iu);
  assert.doesNotMatch(all, /\b(?:May|Shall|Should) I (?:archive|delete)\b/iu);
  assert.doesNotMatch(all, /\bask\b[^\n.]{0,40}\b(?:before|whether to) (?:archiv|delet)/iu);
});
