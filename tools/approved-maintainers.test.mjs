import { test } from "node:test";
import assert from "node:assert/strict";
import {
  APPROVED_MAINTAINER_LOGINS,
  REPOSITORY_OWNER_LOGIN,
  isApprovedMaintainer,
  isRepositoryOwner,
  normalizeLogin,
} from "./approved-maintainers.mjs";
import { OWNER } from "./check_pr_rules.mjs";
import { MAINTAINER_LOGIN } from "./pr-owner-labels.mjs";
import { MAINTAINER } from "./ci-priority-lane.mjs";

test("initial Approved Maintainers list contains only the repository owner", () => {
  assert.deepEqual([...APPROVED_MAINTAINER_LOGINS], ["jayeshvenkat"]);
  assert.equal(REPOSITORY_OWNER_LOGIN, "jayeshvenkat");
});

test("maintainer and owner checks are case-insensitive", () => {
  assert.equal(normalizeLogin(" JayeshVenkat "), "jayeshvenkat");
  assert.equal(isApprovedMaintainer("JayeshVenkat"), true);
  assert.equal(isRepositoryOwner("JAYESHVENKAT"), true);
});

test("contributors and empty logins are not Approved Maintainers", () => {
  assert.equal(isApprovedMaintainer("vsundramurthy"), false);
  assert.equal(isApprovedMaintainer(""), false);
  assert.equal(isApprovedMaintainer(null), false);
  assert.equal(isRepositoryOwner("vsundramurthy"), false);
});

test("CI identity checks read the shared list instead of a private login constant", () => {
  assert.equal(OWNER, REPOSITORY_OWNER_LOGIN);
  assert.equal(MAINTAINER_LOGIN, REPOSITORY_OWNER_LOGIN);
  assert.equal(MAINTAINER, REPOSITORY_OWNER_LOGIN);
});
