"""Synthetic GitHub Actions responses for maintainer-owned PRs."""

from unittest import TestCase
from unittest.mock import patch

from app import distributed_review as review, maintainer_ci

BINDING = dict(pr_number=456, head_sha="a" * 40, head_ref="fix/414", head_repo_id=987)
LOBBY = "lobby-smoke"
LABELS = "pr-owner-labels"
RULES = "enforce-rules-review"
FULL = ("plan", "ci-admission", "enforce-rules", "security-prepare", "security-node",
        "security", "game-performance", "watchdog")
SHARDS = ("security-backend (1)", "security-backend (2)")


class MaintainerCiTests(TestCase):
    def setUp(self):
        self.runs = {LOBBY: [], LABELS: [], RULES: []}
        self.jobs = {}
        self.add_run(10, LOBBY, FULL + SHARDS + ("notify-green",), ("production-alias",))
        self.add_run(11, LABELS, (LABELS,))
        get = patch.object(review, "_github_get", side_effect=self.get)
        self.requests = get.start()
        self.addCleanup(get.stop)

    def add_run(self, number, workflow, passed, skipped=()):
        event = "pull_request_review" if workflow == RULES else "pull_request"
        run = dict(id=number, head_sha=BINDING["head_sha"], head_branch=BINDING["head_ref"],
                   head_repository={"id": BINDING["head_repo_id"]}, pull_requests=[{"number": 456}],
                   event=event, run_attempt=1, status="completed", conclusion="success")
        self.runs[workflow].append(run)
        self.jobs[number] = [
            dict(run_id=number, run_attempt=1, name=name, head_sha=run["head_sha"], status="completed",
                 conclusion="success" if name in passed else "skipped")
            for name in passed + skipped
        ]
        return run

    def get(self, path, params):
        if path.startswith("/actions/runs/"):
            self.assertEqual(params["filter"], "latest")
            jobs = self.jobs[int(path.split("/")[3])]
            return {"total_count": len(jobs), "jobs": jobs}
        workflow = path.split("/")[3].split(".")[0]
        self.assertEqual(params["head_sha"], BINDING["head_sha"])
        self.assertEqual(params["event"], "pull_request_review" if workflow == RULES else "pull_request")
        return {"total_count": len(self.runs[workflow]), "workflow_runs": self.runs[workflow]}

    def blocked(self, protected=False):
        with self.assertRaises(review.DistributedReviewError):
            maintainer_ci.verify(BINDING, protected=protected)

    def test_complete_scope_in_five_reads(self):
        self.assertEqual(maintainer_ci.verify(BINDING, protected=False), 10)
        self.assertEqual(self.requests.call_count, 5)
        self.jobs[10] = [j for j in self.jobs[10] if j["name"] != SHARDS[1]]
        self.assertEqual(maintainer_ci.verify(BINDING, protected=True), 10)
        shard = next(j for j in self.jobs[10] if j["name"] == SHARDS[0])
        shard.update(name="security-backend", conclusion="skipped")
        self.assertEqual(maintainer_ci.verify(BINDING, protected=False), 10)

    def test_unexpanded_backend_matrix_name_counts_only_when_skipped(self):
        # GitHub shows this literal name when the whole matrix job is skipped.
        literal = "security-backend (${{ matrix.shard }})"
        rules_only = tuple(name for name in FULL if name != "enforce-rules") + (literal,)
        self.add_run(12, LOBBY, ("enforce-rules",), rules_only)
        self.assertEqual(maintainer_ci.verify(BINDING, protected=False), 10)
        # A full run whose change needs no backend tests.
        self.add_run(13, LOBBY, FULL, (literal, "production-alias"))
        self.assertEqual(maintainer_ci.verify(BINDING, protected=False), 13)
        job = next(j for j in self.jobs[13] if j["name"] == literal)
        for changed in (dict(conclusion="success"), dict(conclusion="failure"), dict(conclusion="cancelled"),
                        dict(name=SHARDS[0]), dict(name="security-backend (${{ matrix.other }})")):
            with self.subTest(changed=changed), patch.dict(job, changed):
                self.blocked()
        # It cannot sit beside real shards.
        self.jobs[13].append(dict(job, name=SHARDS[0], conclusion="success"))
        self.blocked()

    def test_post_merge_jobs_are_skipped_on_pull_requests(self):
        post_merge_jobs = ("post-merge-owner-labels", "post-merge-test-catalog",
                           "post-merge-test-catalog / regenerate-test-catalog")
        self.add_run(12, LOBBY, FULL + SHARDS, post_merge_jobs)
        self.add_run(13, LOBBY, ("enforce-rules",),
                     tuple(name for name in FULL if name != "enforce-rules") + post_merge_jobs)
        self.assertEqual(maintainer_ci.verify(BINDING, protected=False), 12)
        for number in (12, 13):
            job = self.jobs[number][-1]
            for conclusion in ("success", "failure"):
                with self.subTest(run=number, conclusion=conclusion), patch.dict(job, conclusion=conclusion):
                    self.blocked()

    def test_missing_and_skipped_children_block_even_with_green_aggregate(self):
        jobs = self.jobs[10]
        for name in FULL + (SHARDS[0],):
            with self.subTest(missing=name):
                self.jobs[10] = [j for j in jobs if j["name"] != name]
                self.blocked()
        for name in FULL + SHARDS:
            with self.subTest(skipped=name):
                self.jobs[10] = [dict(j, conclusion="skipped") if j["name"] == name else j for j in jobs]
                self.blocked()
        self.jobs[10] = jobs + [dict(jobs[0], name="future-suite", conclusion="skipped")]
        self.blocked()
        third = dict(jobs[0], name="security-backend (3)")
        self.jobs[10] = jobs + [third]
        self.assertEqual(maintainer_ci.verify(BINDING, protected=False), 10)
        for conclusion in ("skipped", "failure", "cancelled"):
            with patch.dict(third, conclusion=conclusion):
                self.blocked()
        self.jobs[10] = [j for j in jobs if j["name"] != SHARDS[1]] + [third]
        self.blocked()
        self.jobs[10] = jobs + [third, dict(jobs[0], name="security-backend (4)")]
        self.blocked()

    def test_job_evidence_is_bound_and_unique(self):
        for number in (10, 11):
            jobs = self.jobs[number]
            for changed in (dict(status="in_progress"), dict(head_sha="b" * 40), dict(run_id=42),
                            dict(run_attempt=2), dict(conclusion="cancelled")):
                with self.subTest(number=number, changed=changed):
                    self.jobs[number] = [{**jobs[0], **changed}, *jobs[1:]]
                    self.blocked()
            self.jobs[number] = jobs + [jobs[0]]
            self.blocked()
            self.jobs[number] = jobs

    def test_latest_run_must_complete_without_a_rerun(self):
        for workflow in (LOBBY, LABELS):
            newer = self.add_run(15, workflow, FULL + SHARDS if workflow == LOBBY else (LABELS,))
            for changed in (dict(status="queued"), dict(run_attempt=2), dict(conclusion="failure")):
                with self.subTest(workflow=workflow, changed=changed), patch.dict(newer, changed):
                    self.blocked()
            self.runs[workflow].pop()
            with patch.dict(self.runs, {workflow: []}):
                self.blocked()

    def test_malformed_newer_evidence_never_falls_back_to_an_older_run(self):
        newer = self.add_run(12, LABELS, (LABELS,))
        newer["conclusion"] = "failure"
        for changed in (dict(pull_requests=None), dict(head_branch=None), dict(id=11),
                        dict(head_repository={}), dict(pull_requests=[{}]), dict(head_branch="inconsistent")):
            with self.subTest(changed=changed), patch.dict(newer, changed):
                self.blocked()
        # Another PR can legitimately point at the same commit.
        newer["pull_requests"] = [{"number": 789}]
        self.assertEqual(maintainer_ci.verify(BINDING, protected=False), 10)

    def test_no_cross_pr_or_cross_head_evidence(self):
        for workflow in (LOBBY, LABELS):
            for changed in (dict(head_sha="b" * 40), dict(head_repository={"id": 12}),
                            dict(head_branch="other"), dict(event="push"), dict(pull_requests=[{"number": 7}])):
                with self.subTest(workflow=workflow, changed=changed), patch.dict(self.runs[workflow][0], changed):
                    self.blocked()

    def test_rule_edits_do_not_replace_the_full_run(self):
        for number in (12, 13):
            self.add_run(number, LOBBY, ("enforce-rules",), tuple(n for n in FULL if n != "enforce-rules"))
        self.assertEqual(maintainer_ci.verify(BINDING, protected=False), 10)
        self.assertEqual(self.requests.call_count, 7)
        self.jobs[13][0]["conclusion"] = "skipped"
        self.blocked()
        self.jobs[13][0]["conclusion"] = "failure"
        self.blocked()
        self.jobs[13][0]["conclusion"] = "success"
        self.add_run(14, LOBBY, ("enforce-rules",), tuple(n for n in FULL if n != "enforce-rules"))
        self.blocked()

    def waiting(self):
        self.runs[LOBBY][0]["conclusion"] = "failure"
        for job in self.jobs[10]:
            if job["name"] == "enforce-rules":
                job["conclusion"] = "failure"
            if job["name"] == "notify-green":
                job["conclusion"] = "skipped"

    def test_only_protected_approval_wait_can_be_cleared_by_review(self):
        self.waiting()
        self.blocked(protected=True)
        self.add_run(9, RULES, ("enforce-rules",))
        self.blocked(protected=True)
        approval = self.add_run(12, RULES, ("enforce-rules",))
        self.assertEqual(maintainer_ci.verify(BINDING, protected=True), 10)
        self.blocked(protected=False)
        for changed in (dict(pull_requests=[]), dict(pull_requests=[{"number": 123}]),
                        dict(event="pull_request"), dict(head_repository={"id": 333}),
                        dict(head_branch="other"), dict(head_sha="b" * 40), dict(run_attempt=2)):
            with self.subTest(changed=changed), patch.dict(approval, changed):
                self.blocked(protected=True)
        for job in self.jobs[10]:
            if job["name"] in ("security", SHARDS[0]):
                result = "failure"
                with self.subTest(job=job["name"]), patch.dict(job, conclusion=result):
                    self.blocked(protected=True)

    def test_latest_review_must_have_its_own_green_rules_job(self):
        self.add_run(12, RULES, ("enforce-rules",))
        latest = self.add_run(13, RULES, ("enforce-rules",))
        for changed in (dict(status="queued"), dict(conclusion="failure"), dict(run_attempt=2)):
            with self.subTest(changed=changed), patch.dict(latest, changed):
                self.blocked()
        for changed in (dict(name="another"), dict(conclusion="skipped"), dict(head_sha="b" * 40)):
            with self.subTest(changed=changed), patch.dict(self.jobs[13][0], changed):
                self.blocked()

    def test_incomplete_listing_fails_closed(self):
        for key in ("workflow_runs", "jobs"):
            def truncated(path, params):
                result = self.get(path, params)
                if key in result:
                    result["total_count"] += 1
                return result
            self.requests.side_effect = truncated
            self.blocked()

    def test_rules_only_literal_unexpanded_shard_and_empty_backend(self):
        literal = "security-backend (${{ matrix.shard }})"
        self.add_run(12, LOBBY, ("enforce-rules",),
                     tuple(n for n in FULL if n != "enforce-rules") + (literal,))
        self.assertEqual(maintainer_ci.verify(BINDING, protected=False), 10)
        self.jobs[10] = [j for j in self.jobs[10] if j["name"] not in SHARDS]
        self.jobs[10].append(dict(self.jobs[10][0], name=literal, conclusion="skipped"))
        self.assertEqual(maintainer_ci.verify(BINDING, protected=False), 10)
        self.jobs[10][-1]["name"] = "security-backend (1)"
        self.blocked()
