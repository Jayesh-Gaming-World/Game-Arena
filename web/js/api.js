const MiniApi = (() => {
  const base = "";

  async function request(path, options) {
    const response = await fetch(`${base}${path}`, options);
    if (!response.ok) {
      const detail = await response.text();
      throw new Error(detail || `Request failed: ${response.status}`);
    }
    return response.json();
  }

  return {
    health() {
      return request("/health");
    },
    leaderboard(limit = 10) {
      return request(`/api/leaderboard?limit=${limit}`);
    },
    submitScore(payload) {
      return request("/api/scores", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    },
  };
})();
