import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import RecommendationRequest, get_recommendations, health_check


def test_health_check():
    res = health_check()
    assert res["status"] == "healthy"
    assert res["total_destinations"] > 0


def test_recommend_returns_results():
    req = RecommendationRequest(
        preferred_tags=["Beach"],
        liked_places=[],
        bookmarked_places=[],
        top_k=3,
    )
    res = get_recommendations(req)
    assert isinstance(res, dict)
    assert "recommendations" in res
    assert len(res["recommendations"]) > 0
