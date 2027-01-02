"""Route extraction must preserve the published route contract and mounting order."""

from fastapi.routing import APIRoute

from app import dev_control_routes, score_routes
from app.main import app
from app.schemas import CricketLeaderboardEntry, LeaderboardEntry, ScoreOut, StatsOut


def _application_routes():
    # FastAPI may store included routers as lazy wrappers rather than copying
    # their routes into app.routes. Check the effective registration order.
    for route in app.routes:
        contexts = getattr(route, "effective_route_contexts", None)
        if contexts is None:
            yield route
        else:
            yield from contexts()


def _api_routes(routes):
    return [route for route in routes if isinstance(getattr(route, "original_route", route), APIRoute)]


def test_score_router_preserves_http_contract():
    """The existing HTTP integration tests still exercise every moved endpoint."""
    expected = [
        ("POST", "/api/scores", score_routes.create_score, ScoreOut, 201),
        ("GET", "/api/leaderboard", score_routes.leaderboard, list[LeaderboardEntry], None),
        ("POST", "/api/cricket/scores", score_routes.create_cricket_score, ScoreOut, 201),
        ("GET", "/api/cricket/leaderboard", score_routes.cricket_leaderboard, list[CricketLeaderboardEntry], None),
        ("GET", "/api/stats", score_routes.stats, StatsOut, None),
        ("GET", "/api/scores/{score_id}", score_routes.get_score, ScoreOut, None),
    ]
    application_routes = list(_application_routes())
    routes = _api_routes(application_routes)
    indices = []
    for method, path, endpoint, response_model, status in expected:
        matches = [route for route in routes if route.path == path and method in route.methods]
        assert len(matches) == 1, (method, path)
        route = matches[0]
        assert route.endpoint is endpoint
        assert route.name == endpoint.__name__
        assert route.methods == {method}
        assert route.response_model == response_model
        assert route.status_code == status
        assert route.include_in_schema
        indices.append(routes.index(route))
    # In particular, a static web mount can never swallow any of these APIs.
    assert indices == list(range(indices[0], indices[0] + len(expected)))
    for route in application_routes:
        if getattr(route, "name", None) == "web":
            assert application_routes.index(route) > application_routes.index(routes[indices[-1]])
    readiness = next(route for route in routes if route.path == "/api/ready")
    assert routes.index(readiness) < indices[0]


def test_dev_control_router_registration_preserves_order_and_metadata():
    routers = (
        dev_control_routes.feedback_router,
        dev_control_routes.mcp_oauth_router,
        dev_control_routes.feedback_mcp_router,
        dev_control_routes.dev_feedback_router,
        dev_control_routes.dev_secrets_router,
        dev_control_routes.dev_agent_communication_router,
        dev_control_routes.dev_agent_work_router,
        dev_control_routes.dev_agent_management_router,
        dev_control_routes.dev_test_suites_router,
        dev_control_routes.dev_bot_actions_router,
        dev_control_routes.workflow_webhook_router,
        dev_control_routes.code_review_router,
        dev_control_routes.review_knowledge_router,
        dev_control_routes.ci_queue_router,
        dev_control_routes.dev_agent_skillset_router,
        dev_control_routes.pr_repair_provenance_router,
        dev_control_routes.app_merge_router,
    )
    # No duplicate registrations or changed status, auth dependencies, response
    # schema or operation visibility from the composed module.
    application_routes = list(_application_routes())
    routes = _api_routes(application_routes)
    indices = []
    for router in routers:
        for original in router.routes:
            if not isinstance(original, APIRoute):
                continue
            matches = [
                route for route in routes
                if route.path == original.path and route.methods == original.methods
            ]
            assert len(matches) == 1, (original.path, original.methods)
            mounted = matches[0]
            assert mounted.endpoint is original.endpoint
            assert mounted.response_model == original.response_model
            assert mounted.status_code == original.status_code
            assert mounted.include_in_schema == original.include_in_schema
            assert mounted.dependencies == original.dependencies
            assert mounted.name == original.name
            assert mounted.tags == original.tags
            indices.append(routes.index(mounted))
    assert indices
    assert indices == list(range(indices[0], indices[0] + len(indices)))
    client_error_index = next(i for i, route in enumerate(routes) if route.path == "/api/client-error")
    games_status_index = next(i for i, route in enumerate(routes) if route.path == "/api/games/status")
    assert client_error_index < indices[0] <= indices[-1] < games_status_index
