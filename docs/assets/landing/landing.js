const menuToggle = document.querySelector(".menu-toggle");
const siteNav = document.getElementById("site-nav");
const demoQuery = document.getElementById("demo-query");
const demoStatus = document.getElementById("demo-status");
const scenarios = Array.from(document.querySelectorAll("[data-scenario]"));
const chips = Array.from(document.querySelectorAll("[data-filter]"));

function setMenuOpen(isOpen) {
  if (!menuToggle || !siteNav) return;
  menuToggle.setAttribute("aria-expanded", String(isOpen));
  siteNav.classList.toggle("open", isOpen);
}

menuToggle?.addEventListener("click", () => {
  const isOpen = siteNav?.classList.contains("open");
  setMenuOpen(!isOpen);
});

document.addEventListener("click", (event) => {
  if (!siteNav || !menuToggle) return;
  const clickedInside = event.target instanceof Node && siteNav.contains(event.target);
  const clickedToggle = event.target instanceof Node && menuToggle.contains(event.target);

  if (!clickedInside && !clickedToggle) {
    setMenuOpen(false);
  }
});

siteNav?.addEventListener("click", (event) => {
  if (event.target instanceof HTMLAnchorElement) {
    setMenuOpen(false);
  }
});

window.addEventListener("resize", () => {
  if (window.innerWidth > 820) {
    setMenuOpen(false);
  }
});

function updateScenarios(query) {
  if (!demoStatus || scenarios.length === 0) return;

  const normalized = query.trim().toLowerCase();
  const visible = [];

  for (const scenario of scenarios) {
    const haystack = `${scenario.dataset.scenario} ${scenario.textContent}`.toLowerCase();
    const matches = !normalized || haystack.includes(normalized);
    scenario.classList.toggle("hidden", !matches);

    if (matches) {
      visible.push(scenario.querySelector("strong")?.textContent?.trim() ?? "");
    }
  }

  if (!normalized) {
    demoStatus.textContent = "Показаны все сценарии.";
    return;
  }

  if (visible.length === 0) {
    demoStatus.textContent = `По запросу «${query.trim()}» сценариев не найдено. Попробуйте ssh, sync, queue или конфликт.`;
    return;
  }

  demoStatus.textContent = `Подходят сценарии: ${visible.join(", ")}.`;
}

demoQuery?.addEventListener("input", (event) => {
  if (!(event.target instanceof HTMLInputElement)) return;
  chips.forEach((chip) => chip.classList.remove("active"));
  updateScenarios(event.target.value);
});

chips.forEach((chip) => {
  chip.addEventListener("click", () => {
    const filter = chip.dataset.filter ?? "";

    chips.forEach((item) => item.classList.remove("active"));
    chip.classList.add("active");

    if (demoQuery) {
      demoQuery.value = filter;
    }

    updateScenarios(filter);
  });
});
