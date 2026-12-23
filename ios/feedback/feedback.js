(() => {
  function nativePlatform() {
    const reported = window.Capacitor && typeof window.Capacitor.getPlatform === "function"
      ? window.Capacitor.getPlatform()
      : "";
    if (reported === "ios" || reported === "android" || reported === "web") {
      return reported;
    }
    if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
      return "ios";
    }
    if (window.Capacitor || /Android/i.test(navigator.userAgent)) {
      return "android";
    }
    return "web";
  }

  function apiBase() {
    const input = document.querySelector("#api-base");
    const typed = input && "value" in input ? String(input.value).trim().replace(/\/$/, "") : "";
    if (typed) {
      return typed;
    }
    const platform = nativePlatform();
    if (platform === "ios") {
      return "http://127.0.0.1:8000";
    }
    if (platform === "android") {
      return "http://10.0.2.2:8000";
    }
    return "";
  }

  function playerName() {
    const input = document.querySelector("#player-name");
    const typed = input && "value" in input ? String(input.value).trim() : "";
    return (typed || localStorage.getItem("mini-basketball-name") || "Player").slice(0, 24);
  }

  const toggle = document.querySelector("#feedback-toggle");
  const panel = document.querySelector("#feedback-panel");
  const form = document.querySelector("#feedback-form");
  const status = document.querySelector("#feedback-status");
  if (!toggle || !panel || !form || !status) {
    return;
  }

  toggle.addEventListener("click", () => {
    panel.classList.toggle("hidden");
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const kindInput = form.querySelector("input[name='feedback-kind']:checked");
    const messageInput = form.querySelector("#feedback-message");
    const kind = kindInput ? kindInput.value : "bug";
    const message = messageInput ? String(messageInput.value).trim() : "";
    status.textContent = "Sending feedback…";
    try {
      const response = await fetch(`${apiBase()}/api/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          player_name: playerName(),
          kind,
          message,
          platform: nativePlatform(),
        }),
      });
      if (!response.ok) {
        throw new Error(await response.text());
      }
      status.textContent = kind === "bug" ? "Bug report sent." : "Feature request sent.";
      if (messageInput) {
        messageInput.value = "";
      }
    } catch {
      status.textContent = "Could not send feedback. Check the API URL.";
    }
  });
})();
