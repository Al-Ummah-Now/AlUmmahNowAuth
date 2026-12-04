/** White-label step 4: the launcher's and the videos API's URLs are brand data (BRAND.hosts). */
import { describe, expect, it } from "vitest";
import { APP_CATALOG, envUrls } from "./apps";
import { VIDEOS_API_URLS } from "./delete-account";

describe("Al Ummah Now's app URLs are unchanged", () => {
  it("every launcher app, in order, with its per-environment URLs", () => {
    expect(APP_CATALOG.map((app) => [app.id, app.urls])).toEqual([
      ["www", { production: "https://www.alummahnow.net", qa: "https://www.qa.alummahnow.net", stage: "https://www.stage.alummahnow.net", local: "http://localhost:4321" }],
      ["videos", { production: "https://videos.alummahnow.net", qa: "https://videos.qa.alummahnow.net", stage: null, local: "http://localhost:3001" }],
      ["profile", { production: "https://profile.auth.alummahnow.net", qa: "https://profile.auth.qa.alummahnow.net", stage: "https://profile.auth.stage.alummahnow.net", local: "http://localhost:3302" }],
      ["cms", { production: "https://cms.alummahnow.net", qa: "https://cms.qa.alummahnow.net", stage: "https://cms.stage.alummahnow.net", local: "http://localhost:8585" }],
      ["content-admin", { production: "https://admin.alummahnow.net", qa: "https://admin.qa.alummahnow.net", stage: null, local: "http://localhost:3091" }],
      ["auth-admin", { production: "https://admin.auth.alummahnow.net", qa: "https://admin.auth.qa.alummahnow.net", stage: "https://admin.auth.stage.alummahnow.net", local: "http://localhost:3303" }],
    ]);
  });

  it("the videos API per environment", () => {
    expect(VIDEOS_API_URLS).toEqual({
      production: "https://videos.api.alummahnow.net",
      qa: "https://videos.api.qa.alummahnow.net",
      stage: "https://videos.api.stage.alummahnow.net",
      local: "http://localhost:3086",
    });
  });
});

describe("launcher URLs come from the brand", () => {
  it("an environment the brand lacks is hidden; an app it lacks is left out", () => {
    expect(envUrls({ production: "https://account.example.dev", qa: "https://account.qa.example.dev" }, "http://localhost:1")).toEqual({
      production: "https://account.example.dev",
      qa: "https://account.qa.example.dev",
      stage: null,
      local: "http://localhost:1",
    });
    expect(envUrls(undefined, "http://localhost:1")).toBeUndefined();
  });
});
