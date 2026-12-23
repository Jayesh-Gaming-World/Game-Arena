type NativePlatform = "web" | "android" | "ios";

function nativePlatform(): NativePlatform {
  const capacitor = (window as Window & { Capacitor?: { getPlatform?: () => string } }).Capacitor;
  const reported = capacitor?.getPlatform?.();
  if (reported === "ios" || reported === "android" || reported === "web") {
    return reported;
  }
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return "ios";
  }
  if (capacitor || /Android/i.test(navigator.userAgent)) {
    return "android";
  }
  return "web";
}

function apiBase(): string {
  const input = document.querySelector<HTMLInputElement>("#api-base");
  const typed = input?.value.trim().replace(/\/$/, "") ?? "";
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

function playerName(): string {
  const input = document.querySelector<HTMLInputElement>("#player-name");
  const typed = input?.value.trim() ?? "";
  return (typed || localStorage.getItem("mini-basketball-name") || "Player").slice(0, 24);
}

const toggle = document.querySelector<HTMLButtonElement>("#feedback-toggle");
const panel = document.querySelector<HTMLElement>("#feedback-panel");
const form = document.querySelector<HTMLFormElement>("#feedback-form");
const status = document.querySelector<HTMLElement>("#feedback-status");

toggle?.addEventListener("click", () => {
  panel?.classList.toggle("hidden");
});

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const kindInput = form.querySelector<HTMLInputElement>("input[name='feedback-kind']:checked");
  const messageInput = form.querySelector<HTMLTextAreaElement>("#feedback-message");
  const kind = kindInput?.value === "feature" ? "feature" : "bug";
  const message = messageInput?.value.trim() ?? "";
  if (status) {
    status.textContent = "Sending feedback…";
  }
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
    if (status) {
      status.textContent = kind === "bug" ? "Bug report sent." : "Feature request sent.";
    }
    if (messageInput) {
      messageInput.value = "";
    }
  } catch {
    if (status) {
      status.textContent = "Could not send feedback. Check the API URL.";
    }
  }
});
