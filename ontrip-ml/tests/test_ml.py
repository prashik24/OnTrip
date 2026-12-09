from fastapi.testclient import TestClient
from main import app

client = TestClient(app)


def test_health_or_root():
    response = client.get("/")
    assert response.status_code in (200, 404)


def test_recommend_endpoint():
    payload = {
        "places": [
            {
                "id": "goa-baga",
                "name": "Baga Beach",
                "state": "Goa",
                "tag": "Beach",
                "short": "Lively beach with water sports and nightlife.",
                "topAttractions": ["Baga Beach", "Tito's Lane"],
            },
            {
                "id": "jaipur-amber",
                "name": "Amber Fort",
                "state": "Rajasthan",
                "tag": "Heritage",
                "short": "Historic hilltop fort and palace.",
                "topAttractions": ["Amber Fort", "Sheesh Mahal"],
            },
        ],
        "preferred_tags": ["Beach"],
        "liked_place_ids": [],
        "top_k": 2,
    }
    response = client.post("/recommend", json=payload)
    assert response.status_code == 200
    data = response.json()
    assert "recommendations" in data
    assert len(data["recommendations"]) > 0
