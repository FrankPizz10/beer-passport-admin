# Admin dependency security

## Scope and evidence

Audited both committed lockfiles with Node 26.14.0 and npm 11.21.3 on 2026-12-30. Counts are npm vulnerable package entries, including transitive and propagated findings, and can change as the advisory database changes.

| Lockfile | Before (low / moderate / high / critical) | After |
| --- | --- | --- |
| Client | 14 / 28 / 56 / 8 (106) | 9 / 11 / 18 / 0 (38) |
| API | 0 / 8 / 0 / 0 (8) | 0 / 8 / 0 / 0 (8) |

The unused client Google APIs package had no source or script imports and was removed. Firebase JS SDK was updated from 10 to 13 to remove vulnerable Node-only dependencies, including the old undici and gRPC chains. Browser imports and the existing authentication flow remain in use. React Router remains on the latest compatible 6.x release. The WebSocket driver override selects 0.8.3, within faye-websocket's declared range, and also patches the development-only sockjs chain whose declared 0.7 range excludes the fix. Verify the dev server when changing this override.

## CI policy

Client and API run `npm run audit:security` independently. The check queries the registry for the committed lockfile, reports all severities, and fails on audit errors or any high or critical advisory without a matching, unexpired package, advisory ID and severity exception. Moderate and low findings are reported for review. Exceptions in [the policy file](../scripts/security-audit-exceptions.json) expire on 2027-03-31. Review each against the current dependency chain before extending or removing it. New exceptions require a rationale and review in the PR. The exceptions do not suppress npm output.

## Exposure and remediation

- **Browser runtime:** React Router 6 handles routes and URL matching. The high advisory concerns polynomial matching time with crafted paths. The other router advisories cover redirects and SSR hydration. This app uses browser routing, and the SSR hydration path is not used. Review untrusted navigation targets and limit public exposure to hostile URLs. The fix requires React Router 7. Propose a separate router upgrade with navigation and sign-in regression checks.
- **Build tooling:** `react-scripts@5 → SVGR → SVGO → css-select/domutils/nth-check`, HTML Webpack minification, and CSS loaders retain parser and minifier findings. These process checked-in assets during builds. The PostCSS path through resolve-url-loader uses PostCSS 7. Workbox and Webpack plugins retain serialize-javascript findings. Avoid untrusted build inputs. CRA has no compatible upstream fix for the remaining chains. Propose a separately approved build framework migration.
- **Development server:** `react-scripts@5 → webpack-dev-server → webpack-dev-middleware` retains path traversal exposure, and webpack-dev-server has additional cross-origin and request-handling advisories. Keep the development server on loopback and do not expose it to untrusted networks. The fixed middleware requires a major toolchain upgrade.
- **API runtime:** `firebase-admin@13 → Firestore/Storage → google-gax/retry-request/teeny-request → uuid` retains a moderate buffer bounds advisory. The compatible audit fix downgraded gaxios without eliminating the underlying advisory, so the original API lockfile was retained. Admin code does not call UUID directly. Firebase Admin is used for token verification and account operations. Review Firebase Admin 14 and its transitive dependencies separately before upgrading the authentication SDK.

The following inventory lists underlying advisories, excluding npm's repeated parent-package entries. Package paths above describe their exposure. These are registry findings, and do not establish exploitability in the deployed application.

| Project | Package | Advisory | Severity | Description |
| --- | --- | --- | --- | --- |
| client | `@tootallnate/once` | [GHSA-vpq2-c234-7xj6](https://github.com/advisories/GHSA-vpq2-c234-7xj6) | low | @tootallnate/once vulnerable to Incorrect Control Flow Scoping |
| client | `css-what` | [GHSA-4x64-245j-54h4](https://github.com/advisories/GHSA-4x64-245j-54h4) | moderate | css-what accepts and re-emits raw CSS structural delimiters in selectors (scope-escape / CSS injection in consumers) |
| client | `css-what` | [GHSA-2xp8-p559-r942](https://github.com/advisories/GHSA-2xp8-p559-r942) | moderate | css-what: Deeply nested selectors overflow the parser call stack |
| client | `css-what` | [GHSA-9j36-46c5-8qff](https://github.com/advisories/GHSA-9j36-46c5-8qff) | moderate | css-what: Serializing deeply nested selector ASTs exhausts the call stack |
| client | `domutils` | [GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf) | high | domutils: Many nodes from deeply nested or wide documents cause excessive CPU use in removeSubsets() |
| client | `domutils` | [GHSA-f3vc-4w2g-4762](https://github.com/advisories/GHSA-f3vc-4w2g-4762) | moderate | domutils: Deeply nested documents overflow the call stack during text extraction |
| client | `domutils` | [GHSA-5pwf-qwq7-cwxj](https://github.com/advisories/GHSA-5pwf-qwq7-cwxj) | moderate | domutils: Deeply nested documents overflow the call stack in findOne(), existsOne() and getElementById() |
| client | `domutils` | [GHSA-pvqx-4ghw-x6gp](https://github.com/advisories/GHSA-pvqx-4ghw-x6gp) | moderate | domutils: Comparing the positions of deeply nested nodes takes quadratic time |
| client | `domutils` | [GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr) | high | domutils: Nested feed items multiply media objects in getFeed() |
| client | `html-minifier-terser` | [GHSA-rhj3-8v7v-9x9v](https://github.com/advisories/GHSA-rhj3-8v7v-9x9v) | moderate | HTML Minifier: XSS through content of `noscript`, `noframes`, and `noembed` elements |
| client | `html-minifier-terser` | [GHSA-8hjf-fpv2-qp3w](https://github.com/advisories/GHSA-8hjf-fpv2-qp3w) | high | HTML Minifier: Denial of service through quadratic processing time on crafted input |
| client | `html-minifier-terser` | [GHSA-64vc-xmc6-68xc](https://github.com/advisories/GHSA-64vc-xmc6-68xc) | moderate | HTML Minifier: `minifyURLs` origin confusion: same-origin URLs rewritten to `javascript:` (XSS) or cross-origin hosts |
| client | `html-minifier-terser` | [GHSA-w94h-pxwq-2r67](https://github.com/advisories/GHSA-w94h-pxwq-2r67) | moderate | HTML Minifier: XSS through `processScripts` templates when `decodeEntities` or `minifyCSS` is enabled |
| client | `html-minifier-terser` | [GHSA-8qm5-hj8f-2jcg](https://github.com/advisories/GHSA-8qm5-hj8f-2jcg) | moderate | HTML Minifier: XSS through malformed markup read differently than in browsers |
| client | `html-minifier-terser` | [GHSA-fqqw-8w82-9whr](https://github.com/advisories/GHSA-fqqw-8w82-9whr) | high | HTML Minifier: Template injection through escaped template delimiters that minification decodes |
| client | `html-minifier-terser` | [GHSA-xj2w-hgmw-33h3](https://github.com/advisories/GHSA-xj2w-hgmw-33h3) | moderate | HTML Minifier: Cross-site scripting through CSS and JavaScript escapes in attribute values |
| client | `html-minifier-terser` | [GHSA-xwg2-h89f-j6f4](https://github.com/advisories/GHSA-xwg2-h89f-j6f4) | moderate | HTML Minifier: Default `ignoreCustomFragment`s allows XSS by matching text in separate values as one template block |
| client | `nth-check` | [GHSA-rp65-9cf3-cjxr](https://github.com/advisories/GHSA-rp65-9cf3-cjxr) | high | Inefficient Regular Expression Complexity in nth-check |
| client | `postcss` | [GHSA-7fh5-64p2-3v2j](https://github.com/advisories/GHSA-7fh5-64p2-3v2j) | moderate | PostCSS line return parsing error |
| client | `postcss` | [GHSA-qx2v-qp2m-jg93](https://github.com/advisories/GHSA-qx2v-qp2m-jg93) | moderate | PostCSS has XSS via Unescaped </style> in its CSS Stringify Output |
| client | `postcss` | [GHSA-6g55-p6wh-862q](https://github.com/advisories/GHSA-6g55-p6wh-862q) | high | PostCSS: Arbitrary file read and information disclosure via attacker-controlled sourceMappingURL in CSS comments |
| client | `postcss` | [GHSA-fxqj-rqcc-2cmp](https://github.com/advisories/GHSA-fxqj-rqcc-2cmp) | moderate | PostCSS: incomplete fix of GHSA-6g55-p6wh-862q — attacker-controlled sourceMappingURL reads arbitrary .map files when `from` is unset |
| client | `postcss` | [GHSA-r28c-9q8g-f849](https://github.com/advisories/GHSA-r28c-9q8g-f849) | high | PostCSS: Path Traversal in Previous Source Map Auto-Loading (sourceMappingURL) leads to Arbitrary .map File Disclosure |
| client | `react-router` | [GHSA-wrjc-x8rr-h8h6](https://github.com/advisories/GHSA-wrjc-x8rr-h8h6) | moderate | React Router: Open redirect via backslash in <Link> and useNavigate (CVE-2025-68470 bypass) |
| client | `react-router` | [GHSA-337j-9hxr-rhxg](https://github.com/advisories/GHSA-337j-9hxr-rhxg) | moderate | React Router: Arbitrary Constructor Injection via deserializeErrors() in React Router SSR Hydration |
| client | `react-router` | [GHSA-7m2v-44vx-v55w](https://github.com/advisories/GHSA-7m2v-44vx-v55w) | moderate | React Router: Open redirect via tab character in redirect() paths — bypass of the CVE-2026-53669 / CVE-2026-40181 normalization |
| client | `react-router` | [GHSA-x8j4-g9rr-8j87](https://github.com/advisories/GHSA-x8j4-g9rr-8j87) | high | React Router: Polynomial-time ReDoS in matchPath and matchRoutes trailing-slash handling |
| client | `serialize-javascript` | [GHSA-5c6j-r48x-rmvq](https://github.com/advisories/GHSA-5c6j-r48x-rmvq) | high | Serialize JavaScript is Vulnerable to RCE via RegExp.flags and Date.prototype.toISOString() |
| client | `serialize-javascript` | [GHSA-qj8w-gfj5-8c6v](https://github.com/advisories/GHSA-qj8w-gfj5-8c6v) | moderate | Serialize JavaScript has CPU Exhaustion Denial of Service via crafted array-like objects |
| client | `serialize-javascript` | [GHSA-m5mm-p8h7-m29v](https://github.com/advisories/GHSA-m5mm-p8h7-m29v) | low | Serialize JavaScript: Cross-site scripting (XSS) via unescaped </script at the end of a serialized function body |
| client | `svgo` | [GHSA-2p49-hgcm-8545](https://github.com/advisories/GHSA-2p49-hgcm-8545) | high | SVGO removeScripts plugin leaves some executable scripts intact |
| client | `svgo` | [GHSA-4vpr-x523-8j87](https://github.com/advisories/GHSA-4vpr-x523-8j87) | moderate | SVGO: removeScripts incompletely sanitizes executable HTML in SVG foreignObject elements |
| client | `svgo` | [GHSA-w27v-7q3p-w38r](https://github.com/advisories/GHSA-w27v-7q3p-w38r) | high | SVGO: removeScripts allows executable links through namespace and control-character bypasses |
| client | `uuid` | [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq) | moderate | uuid: Missing buffer bounds check in v3/v5/v6 when buf is provided |
| client | `webpack-dev-middleware` | [GHSA-g84c-rxfj-3j2c](https://github.com/advisories/GHSA-g84c-rxfj-3j2c) | high | webpack-dev-middleware vulnerable to Path Traversal via non-slash-terminated publicPath |
| client | `webpack-dev-server` | [GHSA-9jgg-88mc-972h](https://github.com/advisories/GHSA-9jgg-88mc-972h) | moderate | webpack-dev-server users' source code may be stolen when they access a malicious web site with non-Chromium based browser |
| client | `webpack-dev-server` | [GHSA-4v9v-hfq4-rm2v](https://github.com/advisories/GHSA-4v9v-hfq4-rm2v) | moderate | webpack-dev-server users' source code may be stolen when they access a malicious web site |
| client | `webpack-dev-server` | [GHSA-79cf-xcqc-c78w](https://github.com/advisories/GHSA-79cf-xcqc-c78w) | moderate | webpack-dev-server vulnerable to cross-origin source code exposure on non-HTTPS origins |
| client | `webpack-dev-server` | [GHSA-mx8g-39q3-5c79](https://github.com/advisories/GHSA-mx8g-39q3-5c79) | moderate | webpack-dev-server vulnerable to HMR WebSocket interception via permissive user proxies |
| client | `webpack-dev-server` | [GHSA-f5vj-f2hx-8m93](https://github.com/advisories/GHSA-f5vj-f2hx-8m93) | moderate | webpack-dev-server vulnerable to cross-site request forgery via internal developer endpoints |
| client | `webpack-dev-server` | [GHSA-m28w-2pqf-7qgj](https://github.com/advisories/GHSA-m28w-2pqf-7qgj) | moderate | webpack-dev-server vulnerable to denial of service via a malformed Host or Origin header |
| api | `uuid` | [GHSA-w5hq-g745-h8pq](https://github.com/advisories/GHSA-w5hq-g745-h8pq) | moderate | uuid: Missing buffer bounds check in v3/v5/v6 when buf is provided |
