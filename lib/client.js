/**
 * dsh-input-box-styling — client half.
 *
 * Adds a small winter scene above the new-conversation composer:
 *   - workspace / mode selectors move below the input (CSS `order`, marked by
 *     data attributes so no hashed DSH class names are touched);
 *   - snow falls from the top of the conversation pane and settles on the
 *     composer's top edge, never thicker than 4 CSS pixels;
 *   - moving the pointer along the snowy ledge forms and grows a snowball;
 *     it collapses automatically when it reaches its maximum size, and a
 *     click also turns it into a pile;
 *   - snowballs can be dragged onto one another to assemble a snowman.
 *
 * The implementation is deliberately framework-free: a single fixed overlay
 * holds a canvas for particles / snow cap / piles and a handful of DOM nodes
 * for interactive snowballs. Anything unexpected fails open: the stock DSH
 * composer is never modified beyond two reorder rules and data attributes.
 */
window.__ModuleLoader__.load({
  id: "dsh-input-box-styling",
  factory: function (require) {
    "use strict";

    var module = { exports: {} };
    var exports = module.exports;
    var PACKAGE_ID = "dsh-input-box-styling";
    var CONTROLLER_KEY = "__dshInputBoxStylingController";
    var STYLE_ID = "dsh-input-box-styling-style";

    var ATTR_STACK = "data-dsh-snow-stack";
    var ATTR_INPUT = "data-dsh-snow-input";
    var ATTR_ROW = "data-dsh-snow-row";

    var MAX_DEPTH = 8;
    var START_DEPTH = 0.55;
    var MIN_ROLL_DEPTH = 0.62;
    var GROWTH_PER_SECOND = 0.25;
    var HIT_GROWTH = 0.004;
    var ROLL_MIN_R = 6;
    var ROLL_MAX_R = 30;
    var SNOW_PICKUP_RATE = 0.25;
    var SNOW_PACKING = 1;
    var CAP_BINS = 128;
    var DRAG_THRESHOLD = 4;
    var BALL_LIMIT = 18;
    var PILE_LIMIT = 14;
    var SNOWMAN_LIMIT = 6;

    // ─────────────────────────────────────────────────────────────────────
    // Pure helpers (also exported for tests)
    // ─────────────────────────────────────────────────────────────────────

    function clamp(value, lo, hi) {
      return Math.max(lo, Math.min(hi, value));
    }

    function clampCenterX(x, halfWidth, g) {
      var lo = g.left + halfWidth + 2;
      var hi = g.right - halfWidth - 2;
      if (hi < lo) return (g.left + g.right) / 2;
      return clamp(x, lo, hi);
    }

    function randomBetween(a, b) {
      return a + Math.random() * (b - a);
    }

    function nextSnowDepth(current, dt, hits) {
      var base = typeof current === "number" && isFinite(current) ? Math.max(0, current) : 0;
      var step = Math.max(0, Number(dt) || 0);
      var n = Math.max(0, Number(hits) || 0);
      return Math.min(MAX_DEPTH, base + step * GROWTH_PER_SECOND + n * HIT_GROWTH);
    }

    /**
     * Contact patch half-width used while rolling. A larger snowball presses
     * a slightly wider strip of snow, which becomes the trail behind it.
     */
    function snowballContactHalfWidth(radius) {
      return clamp(Number(radius) || ROLL_MIN_R, ROLL_MIN_R, ROLL_MAX_R) * 0.55;
    }

    /**
     * The rolling snowball grows only from snow it actually picks up from the
     * cap. `collectedArea` is measured in square pixels of the snow layer.
     */
    function snowballRadiusFromCollected(previousRadius, collectedArea) {
      var radius = clamp(Number(previousRadius) || ROLL_MIN_R, ROLL_MIN_R, ROLL_MAX_R);
      var area = Math.max(0, Number(collectedArea) || 0);
      if (area <= 0) return radius;
      return Math.min(ROLL_MAX_R, Math.sqrt(radius * radius + (area * SNOW_PACKING) / Math.PI));
    }

    /**
     * Remove a thin layer of snow under the rolling ball. The input is the
     * per-bin thickness profile of the cap; the removed snow area is returned
     * and then transferred into the snowball by snowballRadiusFromCollected.
     */
    function collectSnowFromCap(profile, start, end, x, radius, travel, pickupRate) {
      if (!profile || !profile.length || !(end > start)) return 0;
      var step = Math.abs(Number(travel) || 0);
      if (step <= 0) return 0;
      var rate =
        pickupRate === undefined
          ? SNOW_PICKUP_RATE
          : Math.max(0, Number(pickupRate) || 0);
      if (rate <= 0) return 0;
      var half = snowballContactHalfWidth(radius);
      var n = profile.length;
      var binWidth = (end - start) / n;
      var left = Math.max(start, x - half);
      var right = Math.min(end, x + half);
      if (right <= left) return 0;
      var i0 = clamp(Math.floor((left - start) / binWidth), 0, n - 1);
      var i1 = clamp(Math.floor((right - start - 1e-6) / binWidth), 0, n - 1);
      var snowArea = 0;
      var weightedWidth = 0;
      var i;
      for (i = i0; i <= i1; i++) {
        var binLeft = start + i * binWidth;
        var binRight = binLeft + binWidth;
        var overlap = Math.max(0, Math.min(right, binRight) - Math.max(left, binLeft));
        if (overlap <= 0) continue;
        var depth = Math.max(0, Number(profile[i]) || 0);
        snowArea += depth * overlap;
        weightedWidth += overlap;
      }
      if (!(snowArea > 0) || !(weightedWidth > 0)) return 0;
      var wanted = rate * step * (snowArea / weightedWidth);
      var removed = Math.min(wanted, snowArea);
      if (removed <= 0) return 0;
      var keep = Math.max(0, 1 - removed / snowArea);
      var actual = 0;
      for (var j = i0; j <= i1; j++) {
        var old = Math.max(0, Number(profile[j]) || 0);
        if (old <= 0) continue;
        var next = old * keep;
        profile[j] = next;
        actual += (old - next) * binWidth;
      }
      return actual;
    }

    /**
     * Sweep the ball across the cap instead of sampling only its destination,
     * so a fast horizontal flick still clears the full trail of snow.
     */
    function collectSnowAlongPath(profile, start, end, fromX, toX, radius, pickupRate) {
      if (!profile || !profile.length || !(end > start)) return 0;
      var swap = toX - fromX;
      if (!swap || !isFinite(swap)) return 0;
      var half = snowballContactHalfWidth(radius);
      var samples = Math.max(1, Math.ceil(Math.abs(swap) / Math.max(1.5, half * 0.75)));
      var slice = Math.abs(swap) / samples;
      var collected = 0;
      for (var s = 1; s <= samples; s += 1) {
        collected += collectSnowFromCap(
          profile,
          start,
          end,
          fromX + (swap * s) / samples,
          radius,
          slice,
          pickupRate
        );
      }
      return collected;
    }

    /**
     * A drop only turns into a snowman when the dragged ball is above the
     * other ball and their silhouettes actually touch (a sub-pixel tolerance
     * absorbs rounding). Touching from the side or from below is not enough.
     */
    function snowballsStackOnTop(dragged, other, tolerance) {
      if (!dragged || !other || dragged === other) return false;
      var dx = dragged.x - other.x;
      var dy = dragged.y - other.y;
      var slack = tolerance === undefined ? 0.75 : Math.max(0, Number(tolerance) || 0);
      var reach = dragged.r + other.r + slack;
      if (dy > -0.5) return false;
      if (dx * dx + dy * dy > reach * reach) return false;
      return true;
    }

    function ballRestCenter(groundY, radius) {
      return groundY - radius + 1;
    }

    /**
     * The lower ball becomes the body and the upper ball becomes the head at
     * their real radii: a 60px head ball paints a 30px-radius head, and a
     * 40px body ball paints a 20px-radius body. Decorative parts follow the
     * ball they belong to (arms/buttons the body, hat/face the head).
     */
    function snowmanSpec(bodyRadius, headRadius) {
      var bodyR = clamp(Number(bodyRadius) || 24, ROLL_MIN_R, ROLL_MAX_R);
      var headR = clamp(Number(headRadius) || 18, ROLL_MIN_R, ROLL_MAX_R);
      var bodyScale = bodyR / 34;
      var headScale = headR / 23;
      var halfWidth = Math.ceil(Math.max(1.7 * bodyR, 1.04 * headR) + 3);
      var topPad = (40 / 23) * headR + 4;
      var headCenterY = topPad + headR;
      var overlap = Math.min(bodyR, headR) * 0.06;
      var bodyCenterY = headCenterY + headR - overlap + bodyR;
      var neckY = headCenterY + headR - overlap * 0.5;
      var bodyBottom = bodyCenterY + bodyR;
      var totalHeight = Math.ceil(bodyBottom + 10);
      return {
        bodyR: bodyR,
        headR: headR,
        bodyScale: bodyScale,
        headScale: headScale,
        scarfScale: clamp(Math.min(bodyR, headR) / 23, 0.32, 1.3),
        halfWidth: halfWidth,
        width: halfWidth * 2,
        height: totalHeight,
        bodyCenterY: bodyCenterY,
        headCenterY: headCenterY,
        neckY: neckY,
        bodyBottom: bodyBottom
      };
    }

    function buildSnowballSvg(id) {
      var shadeId = "dsh-snow-ball-shade-" + id;
      var shineId = "dsh-snow-ball-shine-" + id;
      return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" aria-hidden="true" focusable="false">' +
        "<defs>" +
        '<radialGradient id="' + shadeId + '" cx="33%" cy="26%" r="80%">' +
        '<stop offset="0" stop-color="#ffffff"/>' +
        '<stop offset=".36" stop-color="#f8fcff"/>' +
        '<stop offset=".68" stop-color="#dcecf9"/>' +
        '<stop offset=".9" stop-color="#bcd8ef"/>' +
        '<stop offset="1" stop-color="#92b9db"/>' +
        "</radialGradient>" +
        '<radialGradient id="' + shineId + '" cx="50%" cy="50%" r="50%">' +
        '<stop offset="0" stop-color="#ffffff" stop-opacity=".95"/>' +
        '<stop offset=".55" stop-color="#ffffff" stop-opacity=".5"/>' +
        '<stop offset="1" stop-color="#ffffff" stop-opacity="0"/>' +
        "</radialGradient>" +
        "</defs>" +
        '<circle cx="50" cy="50" r="48.4" fill="url(#' + shadeId + ')" stroke="#86afd2" stroke-width="3.2"/>' +
        '<ellipse cx="35" cy="29" rx="18" ry="13" transform="rotate(-28 35 29)" fill="url(#' + shineId + ')"/>' +
        '<path d="M20 62 C25 79 47 90 73 84" fill="none" stroke="#ffffff" stroke-opacity=".42" stroke-width="2.2" stroke-linecap="round"/>' +
        '<g fill="#6f9bc1" fill-opacity=".34">' +
        '<circle cx="64" cy="66" r="2.5"/><circle cx="71" cy="75" r="1.6"/>' +
        '<circle cx="55" cy="77" r="1.9"/><circle cx="45" cy="72" r="1.4"/>' +
        "</g>" +
        '<g fill="#ffffff" fill-opacity=".86"><circle cx="29" cy="44" r="1.7"/><circle cx="38" cy="21" r="1.1"/></g>' +
        "</svg>"
      );
    }

    /**
     * Find the hero workspace/mode row among a composer stack's children.
     * Works on real Elements and on tiny test doubles exposing the same
     * hasAttribute / querySelectorAll / querySelector methods.
     */
    function findWorkspaceRowNode(stack, inputRoot) {
      if (!stack || !inputRoot || !stack.children) return null;
      var list = Array.prototype.slice.call(stack.children);
      var candidates = [];
      var i;
      for (i = 0; i < list.length; i++) {
        var node = list[i];
        if (node === inputRoot) continue;
        if (node.nodeType && node.nodeType !== 1) continue;
        if (node.hasAttribute && node.hasAttribute("data-composer-dock")) continue;
        if (node.hidden) continue;
        candidates.push(node);
      }
      for (i = 0; i < candidates.length; i++) {
        var menus = candidates[i].querySelectorAll
          ? candidates[i].querySelectorAll('button[aria-haspopup="menu"]')
          : null;
        if (menus && menus.length >= 2) return candidates[i];
      }
      // Narrow widths can fold one selector away; a single menu trigger in a
      // non-dock sibling is still a strong enough signal for the hero row.
      for (i = 0; i < candidates.length; i++) {
        var c = candidates[i];
        if (!c.querySelector) continue;
        if (c.querySelector('[data-composer-card]')) continue;
        if (c.querySelector('button[aria-haspopup="menu"]')) return c;
      }
      return null;
    }

    function buildSnowmanSvg(id, bodyRadius, headRadius) {
      var spec = snowmanSpec(bodyRadius, headRadius);
      var cx = spec.halfWidth;
      var bodyId = "dsh-snow-body-" + id;
      var headId = "dsh-snow-head-" + id;
      var hatId = "dsh-snow-hat-" + id;
      var scarfId = "dsh-snow-scarf-" + id;
      var noseId = "dsh-snow-nose-" + id;
      var bodyT =
        "translate(" +
        cx +
        " " +
        spec.bodyCenterY.toFixed(2) +
        ") scale(" +
        spec.bodyScale.toFixed(5) +
        ") translate(-70 -88)";
      var headT =
        "translate(" +
        cx +
        " " +
        spec.headCenterY.toFixed(2) +
        ") scale(" +
        spec.headScale.toFixed(5) +
        ") translate(-70 -41)";
      var scarfT =
        "translate(" +
        cx +
        " " +
        spec.neckY.toFixed(2) +
        ") scale(" +
        spec.scarfScale.toFixed(5) +
        ") translate(-70 -64)";
      var shadowRx = Math.max(8, spec.bodyR * 1.17);
      var shadowRy = clamp(spec.bodyR * 0.19, 1.6, 5.4);
      return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
        spec.width +
        " " +
        spec.height +
        '" aria-hidden="true" focusable="false">' +
        "<defs>" +
        '<radialGradient id="' + bodyId + '" cx="34%" cy="27%" r="82%">' +
        '<stop offset="0" stop-color="#ffffff"/>' +
        '<stop offset=".42" stop-color="#f3f9ff"/>' +
        '<stop offset=".76" stop-color="#d0e5f6"/>' +
        '<stop offset="1" stop-color="#a8c7e1"/>' +
        "</radialGradient>" +
        '<radialGradient id="' + headId + '" cx="35%" cy="28%" r="82%">' +
        '<stop offset="0" stop-color="#ffffff"/>' +
        '<stop offset=".48" stop-color="#f5faff"/>' +
        '<stop offset=".82" stop-color="#d3e7f7"/>' +
        '<stop offset="1" stop-color="#b3d1e9"/>' +
        "</radialGradient>" +
        '<linearGradient id="' + hatId + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="#3d4a5c"/>' +
        '<stop offset=".55" stop-color="#253241"/>' +
        '<stop offset="1" stop-color="#17212c"/>' +
        "</linearGradient>" +
        '<linearGradient id="' + scarfId + '" x1="0" y1="0" x2="1" y2="1">' +
        '<stop offset="0" stop-color="#f47a69"/>' +
        '<stop offset=".6" stop-color="#df5045"/>' +
        '<stop offset="1" stop-color="#b63a33"/>' +
        "</linearGradient>" +
        '<linearGradient id="' + noseId + '" x1="0" y1="0" x2="1" y2="0">' +
        '<stop offset="0" stop-color="#ffc05c"/>' +
        '<stop offset=".65" stop-color="#f58b2e"/>' +
        '<stop offset="1" stop-color="#de6a1c"/>' +
        "</linearGradient>" +
        "</defs>" +
        '<ellipse cx="' +
        cx +
        '" cy="' +
        (spec.bodyBottom + 2.2).toFixed(2) +
        '" rx="' +
        shadowRx.toFixed(2) +
        '" ry="' +
        shadowRy.toFixed(2) +
        '" fill="rgba(5,15,28,.28)"/>' +
        // body group: arms, body sphere and buttons follow the lower ball
        '<g class="dsh-snow-body" transform="' +
        bodyT +
        '">' +
        '<g stroke="#70503d" stroke-width="2.9" stroke-linecap="round" fill="none">' +
        '<path d="M42 86 C30 80 22 74 13 75"/>' +
        '<path d="M27 79 L21 68"/><path d="M36 83 L30 93"/>' +
        '<path d="M98 86 C110 80 118 75 127 77"/>' +
        '<path d="M113 79 L119 68"/><path d="M104 83 L111 93"/>' +
        "</g>" +
        '<circle class="dsh-snow-body-sphere" cx="70" cy="88" r="34" fill="url(#' + bodyId + ')"/>' +
        '<ellipse cx="56" cy="77" rx="12" ry="17" fill="rgba(255,255,255,.18)" transform="rotate(-24 56 77)"/>' +
        '<g fill="rgba(255,255,255,.55)">' +
        '<circle cx="58" cy="84" r="1"/><circle cx="82" cy="97" r="1.2"/>' +
        '<circle cx="63" cy="107" r=".85"/><circle cx="89" cy="73" r=".8"/>' +
        "</g>" +
        '<g fill="#273544">' +
        '<circle cx="70" cy="79" r="2.5"/><circle cx="70" cy="91" r="2.5"/>' +
        '<circle cx="70" cy="103" r="2.5"/>' +
        "</g>" +
        '<g fill="rgba(255,255,255,.72)">' +
        '<circle cx="69.2" cy="78.2" r=".8"/><circle cx="69.2" cy="90.2" r=".8"/>' +
        '<circle cx="69.2" cy="102.2" r=".8"/>' +
        "</g>" +
        "</g>" +
        // head group: face and hat follow the upper ball
        '<g class="dsh-snow-head" transform="' +
        headT +
        '">' +
        '<circle class="dsh-snow-head-sphere" cx="70" cy="41" r="23" fill="url(#' + headId + ')"/>' +
        '<g class="dsh-snow-eyes">' +
        '<g class="dsh-snow-eye" data-dsh-snow-eye="left" data-eye-x="62" data-eye-y="38" transform="translate(62 38)">' +
        '<ellipse cx="0" cy="0" rx="5.6" ry="5.8" fill="#f6fbff" stroke="#9cbcd7" stroke-width=".7"/>' +
        '<circle class="dsh-snow-pupil" cx="0" cy="0" r="2.75" fill="#1c2835"/>' +
        '<circle class="dsh-snow-glint" cx="-.9" cy="-1" r=".85" fill="#ffffff" fill-opacity=".92"/>' +
        "</g>" +
        '<g class="dsh-snow-eye" data-dsh-snow-eye="right" data-eye-x="78" data-eye-y="38" transform="translate(78 38)">' +
        '<ellipse cx="0" cy="0" rx="5.6" ry="5.8" fill="#f6fbff" stroke="#9cbcd7" stroke-width=".7"/>' +
        '<circle class="dsh-snow-pupil" cx="0" cy="0" r="2.75" fill="#1c2835"/>' +
        '<circle class="dsh-snow-glint" cx="-.9" cy="-1" r=".85" fill="#ffffff" fill-opacity=".92"/>' +
        "</g>" +
        "</g>" +
        '<path d="M70 42 L88 46 L71 50 Z" fill="url(#' + noseId + ')"/>' +
        '<circle cx="70.5" cy="46" r="2.8" fill="#ffa63f"/>' +
        '<g fill="#2b3948">' +
        '<circle cx="61" cy="52" r="1.35"/><circle cx="66" cy="55" r="1.35"/>' +
        '<circle cx="72" cy="56" r="1.35"/><circle cx="78" cy="54" r="1.35"/>' +
        "</g>" +
        '<path d="M53 18 L56 3 C61 1 79 1 84 3 L87 18 Z" fill="url(#' + hatId + ')"/>' +
        '<rect x="50" y="16.5" width="40" height="5.6" rx="2.8" fill="#19232e"/>' +
        '<path d="M53.5 11.5 L86.5 11.5 L87 16 L53 16 Z" fill="url(#' + scarfId + ')"/>' +
        '<ellipse cx="55.2" cy="7.4" rx="2.2" ry="4.6" fill="rgba(255,255,255,.16)"/>' +
        "</g>" +
        // scarf wraps the seam between the two independently scaled spheres
        '<g transform="' +
        scarfT +
        '">' +
        '<path d="M49 59 C55 66 84 66 92 57 L93 64 C87 72 54 72 47 65 Z" fill="url(#' + scarfId + ')"/>' +
        '<path d="M83 64 C88 70 90 80 87 92 L96 94 C99 82 97 70 91 62 Z" fill="#d94b41"/>' +
        '<path d="M86 91 L96 93 L94 99 L84 96 Z" fill="#ac352f"/>' +
        '<path d="M86 68 C88 75 88 82 87 89" fill="none" stroke="rgba(255,196,184,.7)" stroke-width="1.1" stroke-linecap="round"/>' +
        "</g>" +
        "</svg>"
      );
    }

    // ─────────────────────────────────────────────────────────────────────
    // Scoped CSS
    // ─────────────────────────────────────────────────────────────────────

    var CSS = `
[data-dsh-snow-input]{order:2!important;padding-bottom:0!important;}
[data-dsh-snow-row]{order:3!important;margin-top:-2px!important;}
.dsh-snow-layer{position:fixed;inset:0;z-index:40;overflow:hidden;pointer-events:none;contain:strict;}
.dsh-snow-canvas{position:absolute;inset:0;display:block;width:100%;height:100%;pointer-events:none;}
.dsh-snow-cap-hit{position:absolute;left:0;top:0;width:1px;height:1px;display:block;pointer-events:auto;cursor:ew-resize;touch-action:none;-webkit-tap-highlight-color:transparent;background:transparent;}
.dsh-snow-entities{position:absolute;inset:0;pointer-events:none;}
.dsh-snow-ball{
  position:absolute;box-sizing:border-box;display:block;padding:0;border:0;border-radius:50%!important;
  background:none!important;box-shadow:none!important;
  font-size:12px;line-height:1;pointer-events:auto;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none;
  outline:none;-webkit-tap-highlight-color:transparent;
  filter:drop-shadow(0 .12em .16em rgba(5,15,28,.30));
  transition:filter .18s ease,transform .18s ease;
  will-change:transform,filter;
}
.dsh-snow-ball>svg{display:block;width:100%;height:100%;pointer-events:none;overflow:visible;border-radius:50%;}
.dsh-snow-ball:hover{filter:brightness(1.06) drop-shadow(0 .14em .2em rgba(5,15,28,.32));}
.dsh-snow-ball.is-rolling{cursor:ew-resize;filter:brightness(1.08) drop-shadow(0 0 .3em rgba(214,238,255,.85));}
.dsh-snow-ball.is-grabbed{cursor:grabbing;filter:brightness(1.05) drop-shadow(0 .16em .22em rgba(5,15,28,.34));}
.dsh-snow-ball.is-dragging{cursor:grabbing;z-index:9;filter:brightness(1.08) drop-shadow(0 .24em .3em rgba(4,13,25,.4));transform:scale(1.04);}
.dsh-snow-ball.is-stacking{cursor:grabbing;z-index:9;filter:brightness(1.1) drop-shadow(0 0 .32em rgba(203,235,255,.92));transform:scale(1.04);}
.dsh-snow-ball.is-collapsing{pointer-events:none;animation:dsh-snow-ball-collapse .3s cubic-bezier(.3,.1,.7,1) forwards;}
.dsh-snow-ball:focus-visible{outline:3px solid rgba(166,214,255,.95);outline-offset:3px;}
@keyframes dsh-snow-ball-collapse{0%{opacity:1;transform:scale(1,1);}70%{opacity:.95;}100%{opacity:0;transform:translateY(35%) scale(1.72,.24);}}
.dsh-snowman{
  position:absolute;pointer-events:none;user-select:none;-webkit-user-select:none;transform-origin:50% calc(100% - 10px);
  animation:dsh-snowman-pop .62s cubic-bezier(.22,.84,.3,1) both;
  filter:drop-shadow(0 .14em .18em rgba(5,15,28,.24));
  will-change:transform;
}
.dsh-snowman svg{display:block;width:100%;height:100%;overflow:visible;}
.dsh-snowman.is-leaving{animation:dsh-snowman-out .36s ease forwards;}
@keyframes dsh-snowman-pop{
  0%{opacity:0;transform:translateY(-12%) scale(.16,.12);}
  20%{opacity:1;transform:translateY(0) scale(1.24,.8);}
  38%{transform:translateY(-5%) scale(.88,1.16);}
  55%{transform:translateY(0) scale(1.12,.9);}
  71%{transform:translateY(-2%) scale(.96,1.05);}
  85%{transform:translateY(0) scale(1.03,.98);}
  100%{opacity:1;transform:translateY(0) scale(1,1);}
}
@keyframes dsh-snowman-out{0%{opacity:1;transform:scale(1,1);}100%{opacity:0;transform:translateY(12%) scale(.7,.2);}}
@media (prefers-reduced-motion: reduce){
  .dsh-snow-ball{transition:none;}
  .dsh-snowman{animation-duration:.01s;}
  .dsh-snowman.is-leaving{animation-duration:.01s;}
}
`;

    // ─────────────────────────────────────────────────────────────────────
    // DOM helpers
    // ─────────────────────────────────────────────────────────────────────

    /**
     * The composer card is wrapped differently across DSH builds: in the
     * desktop build it sits directly in the composer stack, while the web
     * build adds a slot wrapper (and a card root wrapper) around it. Walk up
     * from the card until a direct child of the current ancestor is a sibling
     * of the hero workspace row; that ancestor is the flex stack to reorder,
     * and the child containing the card is the item that moves below the row.
     */
    function findComposerTarget(card) {
      if (!card || !card.closest) return null;
      var seat = card.closest("[data-composer-seat]");
      if (!seat) return null;
      var inputRoot = card;
      var stack = card.parentElement;
      while (stack && stack !== seat && seat.contains(stack)) {
        var row = findWorkspaceRowNode(stack, inputRoot);
        if (row) {
          // `display: contents` wrappers (for example the web build's
          // conversation slot) generate no box, so `order` on them is
          // ignored. Mark the outermost real box between the card and the
          // stack instead.
          var reorderItem = card;
          for (var node = card.parentElement; node && node !== stack; node = node.parentElement) {
            var display = "";
            try {
              display = window.getComputedStyle(node).display;
            } catch (error) {
              display = "";
            }
            if (display !== "contents") reorderItem = node;
          }
          return { card: card, inputRoot: reorderItem, stack: stack, row: row };
        }
        inputRoot = stack;
        stack = stack.parentElement;
      }
      return null;
    }

    function findTargets() {
      if (typeof document === "undefined") return null;
      var cards = document.querySelectorAll("[data-composer-card]");
      for (var i = 0; i < cards.length; i++) {
        var target = findComposerTarget(cards[i]);
        if (target) return target;
      }
      return null;
    }

    function releaseCapture(el, pointerId) {
      try {
        if (el && el.releasePointerCapture && pointerId !== null && pointerId !== undefined) {
          el.releasePointerCapture(pointerId);
        }
      } catch (error) {
        /* synthetic events or an already-released capture */
      }
    }

    function createFlakeSprites() {
      var round = document.createElement("canvas");
      round.width = 64;
      round.height = 64;
      var rc = round.getContext("2d");
      var rg = rc.createRadialGradient(32, 32, 0, 32, 32, 32);
      rg.addColorStop(0, "rgba(255,255,255,1)");
      rg.addColorStop(0.18, "rgba(248,252,255,.98)");
      rg.addColorStop(0.32, "rgba(236,246,255,.72)");
      rg.addColorStop(0.58, "rgba(214,234,252,.2)");
      rg.addColorStop(1, "rgba(200,225,250,0)");
      rc.fillStyle = rg;
      rc.fillRect(0, 0, 64, 64);

      var crystal = document.createElement("canvas");
      crystal.width = 64;
      crystal.height = 64;
      var cc = crystal.getContext("2d");
      var cg = cc.createRadialGradient(32, 32, 0, 32, 32, 31);
      cg.addColorStop(0, "rgba(240,249,255,.55)");
      cg.addColorStop(0.55, "rgba(220,239,255,.16)");
      cg.addColorStop(1, "rgba(210,235,255,0)");
      cc.fillStyle = cg;
      cc.fillRect(0, 0, 64, 64);
      cc.strokeStyle = "rgba(246,252,255,.94)";
      cc.lineWidth = 2.1;
      cc.lineCap = "round";
      for (var i = 0; i < 6; i++) {
        var a = (i * Math.PI) / 3;
        var ux = Math.cos(a);
        var uy = Math.sin(a);
        cc.beginPath();
        cc.moveTo(32, 32);
        cc.lineTo(32 + ux * 22, 32 + uy * 22);
        cc.stroke();
        var bx = 32 + ux * 13;
        var by = 32 + uy * 13;
        var ex = 32 + ux * 18;
        var ey = 32 + uy * 18;
        for (var s = -1; s <= 1; s += 2) {
          var b = a + (s * Math.PI) / 3;
          cc.beginPath();
          cc.moveTo(bx, by);
          cc.lineTo(bx + Math.cos(b) * 5.5, by + Math.sin(b) * 5.5);
          cc.moveTo(ex, ey);
          cc.lineTo(ex + Math.cos(b) * 4, ey + Math.sin(b) * 4);
          cc.stroke();
        }
      }
      cc.fillStyle = "rgba(255,255,255,.98)";
      cc.beginPath();
      cc.arc(32, 32, 3.1, 0, Math.PI * 2);
      cc.fill();
      return { round: round, crystal: crystal };
    }

    // ─────────────────────────────────────────────────────────────────────
    // Snow scene (one per active new-conversation composer)
    // ─────────────────────────────────────────────────────────────────────

    function createSnowScene(target) {
      var card = target.card;
      var layer = document.createElement("div");
      layer.className = "dsh-snow-layer";
      layer.setAttribute("data-dsh-snow-layer", "");
      layer.setAttribute("aria-label", "输入框积雪互动");

      var canvas = document.createElement("canvas");
      canvas.className = "dsh-snow-canvas";
      canvas.setAttribute("aria-hidden", "true");

      var capHit = document.createElement("div");
      capHit.className = "dsh-snow-cap-hit";
      capHit.setAttribute("aria-hidden", "true");

      var entitiesEl = document.createElement("div");
      entitiesEl.className = "dsh-snow-entities";

      layer.appendChild(canvas);
      layer.appendChild(capHit);
      layer.appendChild(entitiesEl);
      document.body.appendChild(layer);

      var ctx = canvas.getContext("2d");
      var sprites = createFlakeSprites();
      var initialCap = new Float32Array(CAP_BINS);
      initialCap.fill(START_DEPTH);
      var capHits = new Float32Array(CAP_BINS);
      var state = {
        time: 0,
        depth: START_DEPTH,
        hits: 0,
        cap: initialCap,
        capConsumed: 0,
        particles: [],
        balls: [],
        piles: [],
        snowmen: [],
        bursts: [],
        nextId: 1,
        pileSeed: 1,
        pointer: null
      };
      var geom = {
        ready: false,
        left: 0,
        right: 0,
        groundY: 0,
        regionLeft: 0,
        regionRight: 0,
        regionTop: 0,
        vw: 0,
        vh: 0,
        dpr: 1,
        corner: 20
      };
      var lastMeasure = -1e9;
      var activeRollId = null;
      var roll = null;
      var dragCandidate = null;
      var destroyed = false;
      var raf = 0;
      var lastFrame = (typeof performance !== "undefined" ? performance.now() : Date.now());
      var lastHitSignature = "";
      var particlesDirty = true;
      var resizeObserver = null;

      // ── geometry ──────────────────────────────────────────────────────

      function capRange() {
        var inset = Math.max(7, geom.corner * 0.42);
        return { start: geom.left + inset, end: geom.right - inset };
      }

      function capBinIndexAt(x, range) {
        var span = range.end - range.start;
        if (!(span > 0)) return -1;
        var bin = Math.floor(((x - range.start) / span) * state.cap.length);
        return clamp(bin, 0, state.cap.length - 1);
      }

      function capDepthAtX(x) {
        var range = capRange();
        var span = range.end - range.start;
        if (!(span > 0) || !state.cap.length) return 0;
        var u = clamp((x - range.start) / span, 0, 1);
        var f = u * (state.cap.length - 1);
        var i0 = Math.floor(f);
        var i1 = Math.min(state.cap.length - 1, i0 + 1);
        var mix = f - i0;
        return state.cap[i0] * (1 - mix) + state.cap[i1] * mix;
      }

      function handleGeometryChange(oldGeom, next) {
        if (!next.ready) return;
        state.piles.forEach(function (pile) {
          pile.x = clampCenterX(pile.x, pile.width / 2 + 3, next);
        });
        state.snowmen.forEach(function (snowman) {
          snowman.x = clampCenterX(snowman.x, snowman.spec.halfWidth + 2, next);
          layoutSnowman(snowman);
        });
        updateAllSnowmanEyes();
        state.balls.forEach(function (ball) {
          if (ball.state === "dragging") return;
          ball.x = clampCenterX(ball.x, ball.r + 1, next);
          ball.y = ballRestCenter(next.groundY, ball.r);
          layoutBall(ball);
        });
        state.particles.forEach(function (particle) {
          if (particle.x < next.regionLeft - 12) particle.x = next.regionLeft + 2;
          else if (particle.x > next.regionRight + 12) particle.x = next.regionRight - 2;
          if (particle.y < next.regionTop - 4 || particle.y > next.groundY + 10) {
            respawnParticle(particle, false);
          }
        });
      }

      function measure(force) {
        if (destroyed || !card.isConnected) return false;
        var now = typeof performance !== "undefined" ? performance.now() : Date.now();
        if (!force && now - lastMeasure < 120) return geom.ready;
        lastMeasure = now;
        var rect = card.getBoundingClientRect();
        var content = card.closest("[data-conversation-content]") || card.closest("[data-composer-seat]");
        var cr = content ? content.getBoundingClientRect() : { left: 0, right: window.innerWidth, top: 0 };
        var vw = window.innerWidth || document.documentElement.clientWidth || 1280;
        var vh = window.innerHeight || document.documentElement.clientHeight || 800;
        var dpr = Math.min(2, window.devicePixelRatio || 1);
        var pixelsW = Math.max(1, Math.round(vw * dpr));
        var pixelsH = Math.max(1, Math.round(vh * dpr));
        if (canvas.width !== pixelsW || canvas.height !== pixelsH) {
          canvas.width = pixelsW;
          canvas.height = pixelsH;
        }
        var regionLeft = Math.max(0, cr.left);
        var regionRight = Math.min(vw, cr.right);
        var regionTop = Math.max(0, cr.top);
        var corner = 20;
        try {
          var computed = window.getComputedStyle(card);
          var parsed = parseFloat(computed && computed.borderTopLeftRadius);
          if (isFinite(parsed)) corner = clamp(parsed, 6, 28);
        } catch (error) {
          /* keep default corner */
        }
        var next = {
          ready:
            rect.width > 40 &&
            rect.top > 0 &&
            rect.bottom > 0 &&
            regionRight - regionLeft > 60 &&
            rect.top - regionTop > 16,
          left: rect.left,
          right: rect.right,
          groundY: rect.top,
          regionLeft: regionLeft,
          regionRight: regionRight,
          regionTop: regionTop,
          vw: vw,
          vh: vh,
          dpr: dpr,
          corner: corner
        };
        var oldGeom = geom;
        var oldWidth = oldGeom.ready ? oldGeom.regionRight - oldGeom.regionLeft : 0;
        var newWidth = next.regionRight - next.regionLeft;
        geom = next;
        layer.style.display = next.ready ? "" : "none";
        var significant =
          !oldGeom.ready !== !next.ready ||
          Math.abs(oldGeom.left - next.left) > 0.5 ||
          Math.abs(oldGeom.right - next.right) > 0.5 ||
          Math.abs(oldGeom.groundY - next.groundY) > 0.5 ||
          Math.abs(oldGeom.regionTop - next.regionTop) > 0.5 ||
          Math.abs(oldGeom.regionLeft - next.regionLeft) > 0.5 ||
          Math.abs(oldGeom.regionRight - next.regionRight) > 0.5;
        if (significant) {
          if (oldWidth > 0 && Math.abs(newWidth - oldWidth) > 70) particlesDirty = true;
          handleGeometryChange(oldGeom, next);
        }
        return next.ready;
      }

      // ── particles ─────────────────────────────────────────────────────

      function createParticle() {
        var tier = Math.random();
        var size = tier < 0.45 ? randomBetween(8, 13) : tier < 0.82 ? randomBetween(12, 18) : randomBetween(16, 24);
        var depth = (size - 8) / 16;
        return {
          x: 0,
          y: 0,
          size: size,
          crystal: Math.random() < (size > 11 ? 0.22 : 0.04),
          alpha: clamp(0.3 + depth * 0.58 + randomBetween(-0.04, 0.06), 0.25, 0.95),
          vy: 24 + depth * 54 + randomBetween(0, 9),
          sway: 7 + depth * 17,
          freq: 0.55 + depth * 1.1 + randomBetween(0, 0.35),
          phase: randomBetween(0, Math.PI * 2),
          windFactor: size < 11 ? 0.55 : 1
        };
      }

      function respawnParticle(particle, initial) {
        var top = geom.regionTop;
        var bottom = Math.max(top + 1, geom.groundY - 2);
        particle.x = randomBetween(geom.regionLeft, geom.regionRight);
        particle.y = initial ? randomBetween(top, bottom) : top + randomBetween(0, 8);
        particle.phase = randomBetween(0, Math.PI * 2);
      }

      function resetParticles() {
        particlesDirty = false;
        var width = Math.max(1, geom.regionRight - geom.regionLeft);
        var count = Math.round(clamp(46 + width * 0.15, 62, 168));
        var next = [];
        for (var i = 0; i < count; i++) {
          var particle = createParticle();
          respawnParticle(particle, true);
          next.push(particle);
        }
        state.particles = next;
      }

      // ── snowballs ─────────────────────────────────────────────────────

      function findBall(id) {
        for (var i = 0; i < state.balls.length; i++) {
          if (state.balls[i].id === id) return state.balls[i];
        }
        return null;
      }

      function layoutBall(ball) {
        if (!ball || !ball.el) return;
        var diameter = ball.r * 2;
        ball.el.style.width = diameter + "px";
        ball.el.style.height = diameter + "px";
        ball.el.style.left = ball.x - ball.r + "px";
        ball.el.style.top = ball.y - ball.r + "px";
        ball.el.style.fontSize = ball.r + "px";
      }

      function setBallClass(ball, extra) {
        if (!ball || !ball.el) return;
        var name = "dsh-snow-ball";
        if (ball.state === "rolling") name += " is-rolling";
        else if (ball.state === "dragging") name += " is-dragging";
        if (extra) name += " " + extra;
        ball.el.className = name;
      }

      function updateBallAria(ball) {
        if (!ball || !ball.el) return;
        var level = ball.r < 10 ? "小" : ball.r < 20 ? "中" : "大";
        ball.el.setAttribute(
          "aria-label",
          "雪球（" + level + "），单击或按回车塌成雪堆，拖到另一个雪球上可堆雪人"
        );
      }

      function addBall(x, radius, ballState) {
        var ball = {
          id: state.nextId++,
          x: x,
          y: ballRestCenter(geom.groundY, radius),
          r: radius,
          state: ballState || "rest",
          snowFromCap: 0,
          el: null,
          removed: false
        };
        var el = document.createElement("div");
        el.className = "dsh-snow-ball";
        el.setAttribute("role", "button");
        el.setAttribute("tabindex", "0");
        el.setAttribute("data-dsh-snow-ball", String(ball.id));
        el.style.borderRadius = "50%";
        el.innerHTML = buildSnowballSvg(ball.id);
        el.addEventListener(
          "pointerdown",
          function (event) {
            onBallPointerDown(event, ball);
          },
          { passive: false }
        );
        el.addEventListener("keydown", function (event) {
          onBallKeyDown(event, ball);
        });
        ball.el = el;
        entitiesEl.appendChild(el);
        state.balls.push(ball);
        ball.x = clampCenterX(ball.x, ball.r + 1, geom);
        layoutBall(ball);
        setBallClass(ball);
        updateBallAria(ball);
        pruneExtraBalls(ball.id);
        return ball;
      }

      function pruneExtraBalls(protectedId) {
        while (state.balls.length > BALL_LIMIT) {
          var victim = null;
          for (var i = 0; i < state.balls.length; i++) {
            var candidate = state.balls[i];
            if (candidate.id === protectedId || candidate.state !== "rest") continue;
            victim = candidate;
            break;
          }
          if (!victim) break;
          removeBallFromScene(victim, false);
        }
      }

      function removeBallNode(ball, animate) {
        if (!ball || !ball.el) return;
        var el = ball.el;
        ball.el = null;
        ball.removed = true;
        if (animate) {
          el.className = "dsh-snow-ball is-collapsing";
          setTimeout(function () {
            if (el.parentNode) el.parentNode.removeChild(el);
          }, 320);
        } else if (el.parentNode) {
          el.parentNode.removeChild(el);
        }
      }

      function removeBallFromScene(ball, animate) {
        if (!ball || ball.removed) return;
        if (activeRollId === ball.id) {
          releaseRollCapture();
          activeRollId = null;
          roll = null;
        }
        if (dragCandidate && dragCandidate.ballId === ball.id) {
          releaseCapture(ball.el, dragCandidate.pointerId);
          dragCandidate = null;
        }
        var index = state.balls.indexOf(ball);
        if (index >= 0) state.balls.splice(index, 1);
        removeBallNode(ball, animate);
      }

      function settleBall(ball) {
        if (!ball || ball.removed) return;
        ball.state = "rest";
        ball.x = clampCenterX(ball.x, ball.r + 1, geom);
        ball.y = ballRestCenter(geom.groundY, ball.r);
        layoutBall(ball);
        setBallClass(ball);
      }

      function startRollAt(x, pointerId, pointerType, captureEl) {
        if (!geom.ready) return null;
        var ball = addBall(x, ROLL_MIN_R, "rolling");
        activeRollId = ball.id;
        roll = {
          ballId: ball.id,
          pointerId: pointerId,
          pointerType: pointerType,
          total: 0,
          lastX: x,
          captureEl: captureEl || null
        };
        return ball;
      }

      function releaseRollCapture() {
        if (roll && roll.captureEl) releaseCapture(roll.captureEl, roll.pointerId);
      }

      function finishRoll() {
        if (activeRollId === null) return;
        releaseRollCapture();
        var ball = findBall(activeRollId);
        activeRollId = null;
        roll = null;
        if (ball) settleBall(ball);
      }

      function collapseBall(ball) {
        if (!ball || ball.removed) return;
        if (activeRollId === ball.id) {
          releaseRollCapture();
          activeRollId = null;
          roll = null;
        }
        if (dragCandidate && dragCandidate.ballId === ball.id) {
          releaseCapture(ball.el, dragCandidate.pointerId);
          dragCandidate = null;
        }
        var index = state.balls.indexOf(ball);
        if (index >= 0) state.balls.splice(index, 1);
        var x = ball.x;
        var radius = ball.r;
        removeBallNode(ball, true);
        addPile(x, radius);
        spawnBurst(x, geom.groundY - Math.min(8, radius * 0.5), 16, "snow");
      }

      // ── piles / snowmen / bursts ──────────────────────────────────────

      function addPile(x, radius) {
        var width = clamp(radius * 2.4 + 10, 24, 76);
        var height = clamp(6 + radius * 0.6, 8, 22);
        var pile = {
          id: state.nextId++,
          x: clampCenterX(x, width / 2 + 3, geom),
          width: width,
          height: height,
          age: 0,
          seed: state.pileSeed++,
          leaving: false,
          fadeLeft: 0.36
        };
        state.piles.push(pile);
        var alive = state.piles.filter(function (candidate) {
          return !candidate.leaving;
        });
        while (alive.length > PILE_LIMIT) {
          var oldest = alive.shift();
          oldest.leaving = true;
          oldest.fadeLeft = 0.36;
        }
      }

      function spawnBurst(x, y, count, kind) {
        for (var i = 0; i < count; i++) {
          var angle =
            kind === "twinkle"
              ? randomBetween(0, Math.PI * 2)
              : randomBetween(-Math.PI * 0.9, -Math.PI * 0.1);
          var speed = kind === "twinkle" ? randomBetween(18, 70) : randomBetween(25, 90);
          state.bursts.push({
            x: x + randomBetween(-8, 8),
            y: y + randomBetween(-4, 4),
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed - (kind === "twinkle" ? 12 : 20),
            gravity: kind === "twinkle" ? 40 : 150,
            drag: 0.985,
            age: 0,
            life: kind === "twinkle" ? randomBetween(0.5, 0.95) : randomBetween(0.35, 0.65),
            size: kind === "twinkle" ? randomBetween(1.2, 2.4) : randomBetween(0.9, 2.2),
            kind: kind
          });
        }
        if (state.bursts.length > 90) state.bursts.splice(0, state.bursts.length - 90);
      }

      function layoutSnowman(snowman) {
        if (!snowman || !snowman.el) return;
        var spec = snowman.spec;
        snowman.left = snowman.x - spec.halfWidth;
        snowman.top = geom.groundY + 1 - spec.bodyBottom;
        snowman.el.style.width = spec.width + "px";
        snowman.el.style.height = spec.height + "px";
        snowman.el.style.left = snowman.left + "px";
        snowman.el.style.top = snowman.top + "px";
      }

      function updateSnowmanEyes(snowman, pointerX, pointerY) {
        if (!snowman || !snowman.eyes || !snowman.eyes.length) return;
        var hasPointer =
          typeof pointerX === "number" &&
          isFinite(pointerX) &&
          typeof pointerY === "number" &&
          isFinite(pointerY);
        for (var i = 0; i < snowman.eyes.length; i++) {
          var eye = snowman.eyes[i];
          var ox = 0;
          var oy = 0;
          if (hasPointer) {
            var screenX = snowman.x + (eye.x - 70) * snowman.headScale;
            var screenY =
              snowman.top + snowman.headCenterY + (eye.y - 41) * snowman.headScale;
            var dx = pointerX - screenX;
            var dy = pointerY - screenY;
            var distance = Math.sqrt(dx * dx + dy * dy);
            if (distance > 0.001) {
              var shift = clamp(distance / 14, 0, 1);
              ox = (dx / distance) * 2.25 * shift;
              oy = (dy / distance) * 2.4 * shift;
            }
          }
          if (eye.pupil) {
            eye.pupil.setAttribute("cx", ox.toFixed(2));
            eye.pupil.setAttribute("cy", oy.toFixed(2));
          }
          if (eye.glint) {
            eye.glint.setAttribute("cx", (-0.9 + ox).toFixed(2));
            eye.glint.setAttribute("cy", (-1 + oy).toFixed(2));
          }
        }
      }

      function updateAllSnowmanEyes() {
        var px = state.pointer ? state.pointer.x : null;
        var py = state.pointer ? state.pointer.y : null;
        for (var i = 0; i < state.snowmen.length; i++) {
          updateSnowmanEyes(state.snowmen[i], px, py);
        }
      }

      function meltSnowman(snowman) {
        if (!snowman || !snowman.el) return;
        var el = snowman.el;
        snowman.el = null;
        el.classList.add("is-leaving");
        setTimeout(function () {
          if (el.parentNode) el.parentNode.removeChild(el);
        }, 470);
      }

      function assembleSnowman(a, b, baseBall) {
        if (!a || !b || a === b || a.removed || b.removed) return;
        if (dragCandidate) {
          var dragged = findBall(dragCandidate.ballId);
          if (dragged && dragged.el) releaseCapture(dragged.el, dragCandidate.pointerId);
          dragCandidate = null;
        }
        if (activeRollId === a.id || activeRollId === b.id) {
          releaseRollCapture();
          activeRollId = null;
          roll = null;
        }
        var aIndex = state.balls.indexOf(a);
        var bIndex = state.balls.indexOf(b);
        if (aIndex < 0 || bIndex < 0) return;
        state.balls.splice(Math.max(aIndex, bIndex), 1);
        state.balls.splice(Math.min(aIndex, bIndex), 1);
        removeBallNode(a, false);
        removeBallNode(b, false);

        var base = baseBall === a ? a : baseBall === b ? b : a.y >= b.y ? a : b;
        var topBall = base === a ? b : a;
        var spec = snowmanSpec(base.r, topBall.r);
        var x = clampCenterX(base.x, spec.halfWidth + 2, geom);
        var el = document.createElement("div");
        el.className = "dsh-snowman";
        el.setAttribute("role", "img");
        el.setAttribute("aria-label", "雪人");
        var snowmanId = state.nextId++;
        el.innerHTML = buildSnowmanSvg(snowmanId, base.r, topBall.r);
        var eyeEls = el.querySelectorAll(".dsh-snow-eye");
        var eyes = [];
        for (var e = 0; e < eyeEls.length; e++) {
          var eyeEl = eyeEls[e];
          eyes.push({
            x: parseFloat(eyeEl.getAttribute("data-eye-x")),
            y: parseFloat(eyeEl.getAttribute("data-eye-y")),
            pupil: eyeEl.querySelector(".dsh-snow-pupil"),
            glint: eyeEl.querySelector(".dsh-snow-glint")
          });
        }
        var snowman = {
          id: snowmanId,
          x: x,
          left: 0,
          top: 0,
          spec: spec,
          headCenterY: spec.headCenterY,
          headScale: spec.headScale,
          el: el,
          eyes: eyes
        };
        entitiesEl.appendChild(el);
        layoutSnowman(snowman);

        while (state.snowmen.length >= SNOWMAN_LIMIT) {
          meltSnowman(state.snowmen.shift());
        }
        state.snowmen.push(snowman);
        updateAllSnowmanEyes();
        spawnBurst(x, snowman.top + spec.headCenterY, 18, "twinkle");
        spawnBurst(x, geom.groundY - 20, 12, "snow");
      }

      // ── pointer interaction ───────────────────────────────────────────

      function isPointerOverScene(eventTarget) {
        if (!eventTarget || !eventTarget.closest) return false;
        if (eventTarget.closest(".dsh-snow-ball, .dsh-snowman")) return false;
        if (eventTarget.closest(".dsh-snow-layer")) return true;
        if (eventTarget.closest("[data-conversation-content]")) {
          return !eventTarget.closest('[role="dialog"], [role="menu"], [role="listbox"]');
        }
        return false;
      }

      function isInHoverZone(x, y) {
        if (!geom.ready) return false;
        if (capDepthAtX(x) < MIN_ROLL_DEPTH) return false;
        var h = Math.max(11, Math.ceil(state.depth) + 8);
        return x >= geom.left + 6 && x <= geom.right - 6 && y >= geom.groundY - h && y <= geom.groundY + 2;
      }

      function maybeStartHoverRoll(event) {
        if (activeRollId !== null || dragCandidate) return;
        if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
        if (event.buttons !== 0) return;
        if (!geom.ready) return;
        if (!isInHoverZone(event.clientX, event.clientY)) return;
        if (!isPointerOverScene(event.target)) return;
        var left = geom.left + ROLL_MIN_R + 2;
        var right = geom.right - ROLL_MIN_R - 2;
        var x = clamp(event.clientX, left, Math.max(left, right));
        startRollAt(x, event.pointerId, event.pointerType, null);
      }

      function onCapPointerDown(event) {
        // Mouse users roll by hovering and moving; touch/pen users need a
        // press because there is no hover.
        if (event.pointerType === "mouse") return;
        if (!event.isPrimary) return;
        if (!geom.ready || capDepthAtX(event.clientX) < MIN_ROLL_DEPTH) return;
        if (activeRollId !== null || dragCandidate) return;
        var left = geom.left + ROLL_MIN_R + 2;
        var right = geom.right - ROLL_MIN_R - 2;
        var x = clamp(event.clientX, left, Math.max(left, right));
        startRollAt(x, event.pointerId, event.pointerType, capHit);
        try {
          if (capHit.setPointerCapture) capHit.setPointerCapture(event.pointerId);
        } catch (error) {
          /* optional */
        }
        event.preventDefault();
        event.stopPropagation();
      }

      function onBallPointerDown(event, ball) {
        if (!event.isPrimary) return;
        if (event.pointerType === "mouse" && event.button !== 0) return;
        if (!ball || ball.removed) return;
        state.pointer = { x: event.clientX, y: event.clientY };
        updateAllSnowmanEyes();
        event.preventDefault();
        event.stopPropagation();
        if (activeRollId === ball.id) {
          releaseRollCapture();
          activeRollId = null;
          roll = null;
        }
        if (dragCandidate) cancelDrag(true);
        ball.state = "rest";
        ball.y = ballRestCenter(geom.groundY, ball.r);
        ball.x = clampCenterX(ball.x, ball.r + 1, geom);
        layoutBall(ball);
        dragCandidate = {
          ballId: ball.id,
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          offsetX: event.clientX - ball.x,
          offsetY: event.clientY - ball.y,
          moved: false,
          stackTargetId: null
        };
        setBallClass(ball, "is-grabbed");
        try {
          if (ball.el && ball.el.setPointerCapture) ball.el.setPointerCapture(event.pointerId);
        } catch (error) {
          /* optional */
        }
      }

      function onBallKeyDown(event, ball) {
        if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
        event.preventDefault();
        event.stopPropagation();
        if (activeRollId === ball.id) {
          releaseRollCapture();
          activeRollId = null;
          roll = null;
        }
        collapseBall(ball);
      }

      function cancelDrag(settle) {
        if (!dragCandidate) return;
        var candidate = dragCandidate;
        dragCandidate = null;
        var ball = findBall(candidate.ballId);
        if (!ball) return;
        if (ball.el) releaseCapture(ball.el, candidate.pointerId);
        if (settle && ball.state === "dragging") settleBall(ball);
        else if (settle) settleBall(ball);
        else setBallClass(ball);
      }

      function onPointerMove(event) {
        if (destroyed) return;
        state.pointer = { x: event.clientX, y: event.clientY };
        updateAllSnowmanEyes();

        if (dragCandidate) {
          if (dragCandidate.pointerId !== event.pointerId) return;
          var dragged = findBall(dragCandidate.ballId);
          if (!dragged) {
            dragCandidate = null;
            return;
          }
          if (!dragCandidate.moved) {
            var distance = Math.hypot(event.clientX - dragCandidate.startX, event.clientY - dragCandidate.startY);
            if (distance < DRAG_THRESHOLD) return;
            dragCandidate.moved = true;
            dragged.state = "dragging";
            setBallClass(dragged);
          }
          event.preventDefault();
          var minX = geom.regionLeft + dragged.r;
          var maxX = Math.max(minX, geom.regionRight - dragged.r);
          var minY = geom.regionTop + dragged.r;
          var maxY = Math.max(minY, geom.groundY - dragged.r + 1);
          var freeX = clamp(event.clientX - dragCandidate.offsetX, minX, maxX);
          var freeY = clamp(event.clientY - dragCandidate.offsetY, minY, maxY);
          var stackTarget = null;
          var stackDistance = Infinity;
          for (var i = 0; i < state.balls.length; i++) {
            var other = state.balls[i];
            if (other === dragged || other.removed || other.state !== "rest") continue;
            if (freeY >= other.y - 0.5) continue;
            var sdx = freeX - other.x;
            var sdy = freeY - other.y;
            var touchDistance = dragged.r + other.r;
            var sd = sdx * sdx + sdy * sdy;
            if (sd <= touchDistance * touchDistance && sd < stackDistance) {
              stackDistance = sd;
              stackTarget = other;
            }
          }
          if (stackTarget) {
            // Magnetic seat while still holding the ball. It becomes a snowman
            // only after the pointer is released, never during the drag.
            dragged.x = stackTarget.x;
            dragged.y = stackTarget.y - dragged.r - stackTarget.r;
            dragCandidate.stackTargetId = stackTarget.id;
            setBallClass(dragged, "is-stacking");
          } else {
            dragged.x = freeX;
            dragged.y = freeY;
            dragCandidate.stackTargetId = null;
            setBallClass(dragged);
          }
          layoutBall(dragged);
          return;
        }

        if (activeRollId !== null && roll && event.pointerId === roll.pointerId) {
          var rollingBall = findBall(activeRollId);
          if (!rollingBall) {
            activeRollId = null;
            roll = null;
          } else {
            var target = event.target;
            var targetInScene =
              !target ||
              !target.closest ||
              !!target.closest(".dsh-snow-layer") ||
              !!target.closest("[data-conversation-content]");
            var entity = target && target.closest ? target.closest(".dsh-snow-ball, .dsh-snowman") : null;
            var onOtherEntity = !!entity && entity !== rollingBall.el;
            var outsidePath =
              event.clientX < geom.left - 26 ||
              event.clientX > geom.right + 26 ||
              event.clientY < geom.groundY - 36 ||
              event.clientY > geom.groundY + 16;
            if (!targetInScene || onOtherEntity || outsidePath) {
              finishRoll();
              return;
            }
            var dx = event.clientX - roll.lastX;
            if (dx !== 0) {
              roll.lastX = event.clientX;
              roll.total += Math.abs(dx);
              var ballLeft = geom.left + rollingBall.r + 2;
              var ballRight = Math.max(ballLeft, geom.right - rollingBall.r - 2);
              var nextX = clamp(event.clientX, ballLeft, ballRight);
              var movedX = nextX - rollingBall.x;
              if (movedX !== 0) {
                var cap = capRange();
                var collected = collectSnowAlongPath(
                  state.cap,
                  cap.start,
                  cap.end,
                  rollingBall.x,
                  nextX,
                  rollingBall.r,
                  SNOW_PICKUP_RATE
                );
                if (collected > 0) {
                  rollingBall.snowFromCap += collected;
                  state.capConsumed += collected;
                  rollingBall.r = snowballRadiusFromCollected(rollingBall.r, collected);
                  ballLeft = geom.left + rollingBall.r + 2;
                  ballRight = Math.max(ballLeft, geom.right - rollingBall.r - 2);
                  nextX = clamp(event.clientX, ballLeft, ballRight);
                }
              }
              rollingBall.x = nextX;
              rollingBall.y = ballRestCenter(geom.groundY, rollingBall.r);
              layoutBall(rollingBall);
              if (rollingBall.r >= ROLL_MAX_R - 0.0001) {
                collapseBall(rollingBall);
              }
            }
            return;
          }
        }

        maybeStartHoverRoll(event);
      }

      function onPointerUp(event) {
        if (dragCandidate && dragCandidate.pointerId === event.pointerId) {
          var candidate = dragCandidate;
          var ball = findBall(candidate.ballId);
          if (!ball) {
            dragCandidate = null;
            return;
          }
          if (!candidate.moved) {
            dragCandidate = null;
            if (ball.el) releaseCapture(ball.el, candidate.pointerId);
            collapseBall(ball);
          } else {
            var stackTarget =
              candidate.stackTargetId !== null ? findBall(candidate.stackTargetId) : null;
            if (
              stackTarget &&
              !stackTarget.removed &&
              stackTarget.state === "rest" &&
              snowballsStackOnTop(ball, stackTarget)
            ) {
              // The ball is seated above the other one and the mouse is now
              // released: magnetize the pair into a bouncing snowman.
              assembleSnowman(ball, stackTarget, stackTarget);
            } else {
              dragCandidate = null;
              if (ball.el) releaseCapture(ball.el, candidate.pointerId);
              settleBall(ball);
            }
          }
          return;
        }
        if (roll && roll.captureEl && roll.pointerId === event.pointerId) finishRoll();
      }

      function onPointerCancel(event) {
        if (dragCandidate && dragCandidate.pointerId === event.pointerId) {
          cancelDrag(true);
          return;
        }
        if (roll && roll.captureEl && roll.pointerId === event.pointerId) finishRoll();
      }

      function onWindowBlur() {
        finishRoll();
        if (dragCandidate) cancelDrag(true);
        state.pointer = null;
        updateAllSnowmanEyes();
      }

      function onPointerOut(event) {
        if (!event.relatedTarget) {
          state.pointer = null;
          updateAllSnowmanEyes();
          if (roll && !roll.captureEl) finishRoll();
        }
      }

      function onWindowResize() {
        lastMeasure = -1e9;
        particlesDirty = true;
      }

      // ── update / draw ─────────────────────────────────────────────────

      function updateHitStrip() {
        if (!geom.ready) {
          capHit.style.pointerEvents = "none";
          return;
        }
        var h = Math.max(11, Math.ceil(state.depth) + 8);
        var top = geom.groundY - h;
        var left = geom.left + 5;
        var width = Math.max(0, geom.right - geom.left - 10);
        var active = state.depth >= MIN_ROLL_DEPTH;
        var signature = top.toFixed(1) + "|" + left.toFixed(1) + "|" + width.toFixed(1) + "|" + h + "|" + active;
        if (signature === lastHitSignature) return;
        lastHitSignature = signature;
        capHit.style.left = left + "px";
        capHit.style.top = top + "px";
        capHit.style.width = width + "px";
        capHit.style.height = h + 1 + "px";
        capHit.style.pointerEvents = active ? "auto" : "none";
      }

      function update(dt) {
        state.time += dt;
        var hits = 0;
        capHits.fill(0);
        if (geom.ready) {
          var wind = 8 * Math.sin(state.time * 0.27) + 4 * Math.sin(state.time * 0.11 + 1.3);
          var particles = state.particles;
          for (var i = 0; i < particles.length; i++) {
            var particle = particles[i];
            particle.phase += particle.freq * dt;
            particle.x += (Math.sin(particle.phase) * particle.sway + wind * particle.windFactor) * dt;
            particle.y += particle.vy * dt;
            if (particle.x < geom.regionLeft - 14) particle.x = geom.regionRight + 12;
            else if (particle.x > geom.regionRight + 14) particle.x = geom.regionLeft - 12;
            if (particle.y >= geom.groundY - 0.5) {
              if (particle.x >= geom.left + 6 && particle.x <= geom.right - 6) {
                hits++;
                var hitBin = capBinIndexAt(particle.x, capRange());
                if (hitBin >= 0) capHits[hitBin] += 1;
              }
              respawnParticle(particle, false);
            } else if (particle.y > geom.groundY + 10) {
              respawnParticle(particle, false);
            }
          }
        }
        var deepest = 0;
        for (var c = 0; c < state.cap.length; c++) {
          state.cap[c] = nextSnowDepth(state.cap[c], dt, capHits[c] || 0);
          if (state.cap[c] > deepest) deepest = state.cap[c];
        }
        state.depth = deepest;
        state.hits += hits;

        for (var p = state.piles.length - 1; p >= 0; p--) {
          var pile = state.piles[p];
          pile.age += dt;
          if (pile.leaving) {
            pile.fadeLeft -= dt;
            if (pile.fadeLeft <= 0) state.piles.splice(p, 1);
          }
        }
        for (var b = state.bursts.length - 1; b >= 0; b--) {
          var burst = state.bursts[b];
          burst.age += dt;
          if (burst.age >= burst.life) {
            state.bursts.splice(b, 1);
            continue;
          }
          burst.vy += burst.gravity * dt;
          burst.x += burst.vx * dt;
          burst.y += burst.vy * dt;
          burst.vx *= Math.pow(burst.drag, dt * 60);
        }
        updateHitStrip();
      }

      function capTopAt(x, t, start, end, depth) {
        var u = (x - start) / Math.max(1, end - start);
        var edge = Math.min(1, Math.min(u, 1 - u) / 0.028);
        var fade = Math.sqrt(Math.max(0, edge));
        var wave =
          0.8 +
          0.11 * Math.sin(x * 0.071 + t * 0.55) +
          0.06 * Math.sin(x * 0.19 - t * 0.8 + 1.7) +
          0.03 * Math.sin(x * 0.41 + t * 1.6);
        return geom.groundY - depth * clamp(wave, 0.15, 1) * fade;
      }

      function drawParticles() {
        if (!state.particles.length) return;
        ctx.save();
        ctx.beginPath();
        ctx.rect(
          geom.regionLeft,
          geom.regionTop,
          Math.max(0, geom.regionRight - geom.regionLeft),
          Math.max(0, geom.groundY - geom.regionTop)
        );
        ctx.clip();
        for (var i = 0; i < state.particles.length; i++) {
          var particle = state.particles[i];
          if (particle.y >= geom.groundY - 0.5) continue;
          var fadeIn = clamp((particle.y - geom.regionTop) / 26, 0, 1);
          ctx.globalAlpha = particle.alpha * (0.25 + 0.75 * fadeIn);
          var sprite = particle.crystal ? sprites.crystal : sprites.round;
          var size = particle.size;
          ctx.drawImage(sprite, particle.x - size / 2, particle.y - size / 2, size, size);
        }
        ctx.restore();
      }

      function drawCap() {
        var maxDepth = state.depth;
        if (maxDepth < 0.15) return;
        var inset = Math.max(7, geom.corner * 0.42);
        var start = geom.left + inset;
        var end = geom.right - inset;
        if (end - start < 24) return;
        var bottom = geom.groundY + 0.65;
        var segments = clamp(Math.ceil((end - start) / 7), 32, 200);
        var t = state.time;
        var topAt = function (x) {
          var depth = capDepthAtX(x);
          if (depth < 0.05) return bottom;
          return capTopAt(x, t, start, end, depth);
        };
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(start, bottom);
        ctx.lineTo(start, topAt(start));
        for (var i = 1; i <= segments; i++) {
          var x = start + ((end - start) * i) / segments;
          ctx.lineTo(x, topAt(x));
        }
        ctx.lineTo(end, bottom);
        ctx.closePath();
        var gradient = ctx.createLinearGradient(0, geom.groundY - maxDepth, 0, bottom);
        gradient.addColorStop(0, "rgba(255,255,255,.99)");
        gradient.addColorStop(0.55, "rgba(240,249,255,.98)");
        gradient.addColorStop(1, "rgba(188,215,239,.96)");
        ctx.fillStyle = gradient;
        ctx.fill();
        ctx.strokeStyle = "rgba(60,102,146,.32)";
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(start + 2, bottom);
        ctx.lineTo(end - 2, bottom);
        ctx.stroke();
        ctx.restore();

        // A few glints travel across the top of the snow cap.
        ctx.save();
        for (var g = 0; g < 8; g++) {
          var gx = start + (((g * 0.173 + 0.11) % 1) * (end - start));
          var localDepth = capDepthAtX(gx);
          if (localDepth < 0.25) continue;
          var gy = topAt(gx) - 0.5;
          var a =
            (0.25 + 0.55 * Math.abs(Math.sin(t * 1.3 + g * 2.1))) *
            clamp(localDepth / 2, 0, 1);
          ctx.globalAlpha = a;
          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.arc(gx, gy, 0.75, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      function drawPiles() {
        for (var i = 0; i < state.piles.length; i++) {
          var pile = state.piles[i];
          var grow = clamp(pile.age / 0.36, 0, 1);
          var ease = 1 - Math.pow(1 - grow, 3);
          var bounce = Math.sin(grow * Math.PI) * (1 - grow);
          var sx = 0.52 + 0.48 * ease + 0.12 * bounce;
          var sy = 0.25 + 0.75 * ease - 0.09 * bounce;
          var alpha = pile.leaving ? clamp(pile.fadeLeft / 0.36, 0, 1) : 1;
          if (alpha <= 0) continue;
          var w = pile.width;
          var h = pile.height;
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.translate(pile.x, geom.groundY + 1);
          ctx.scale(sx, sy);
          // soft contact shadow
          ctx.fillStyle = "rgba(26,54,84,.22)";
          ctx.beginPath();
          ctx.ellipse(0, 0.5, w * 0.52, 2.4, 0, 0, Math.PI * 2);
          ctx.fill();
          // lumpy mound
          ctx.beginPath();
          ctx.moveTo(-w / 2, 0);
          ctx.bezierCurveTo(-w * 0.48, -h * 0.28, -w * 0.45, -h * 0.64, -w * 0.3, -h * 0.82);
          ctx.bezierCurveTo(-w * 0.22, -h * 0.97, -w * 0.1, -h, -w * 0.02, -h * 0.87);
          ctx.bezierCurveTo(w * 0.06, -h * 0.82, w * 0.1, -h * 0.66, w * 0.16, -h * 0.62);
          ctx.bezierCurveTo(w * 0.24, -h * 0.92, w * 0.34, -h * 0.86, w * 0.4, -h * 0.62);
          ctx.bezierCurveTo(w * 0.45, -h * 0.4, w * 0.48, -h * 0.16, w * 0.5, 0);
          ctx.closePath();
          var gradient = ctx.createLinearGradient(0, -h, 0, 1);
          gradient.addColorStop(0, "rgba(255,255,255,.99)");
          gradient.addColorStop(0.5, "rgba(238,247,255,.98)");
          gradient.addColorStop(1, "rgba(171,205,233,.98)");
          ctx.fillStyle = gradient;
          ctx.fill();
          ctx.strokeStyle = "rgba(86,130,171,.28)";
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.moveTo(-w * 0.48, 0);
          ctx.lineTo(w * 0.48, 0);
          ctx.stroke();
          if (grow > 0.65) {
            var sparkleAlpha = (grow - 0.65) / 0.35;
            for (var s = 0; s < 3; s++) {
              var fx = (((Math.sin((pile.seed + 1) * (s + 3) * 12.9898) * 43758.5453) % 1) + 1) % 1;
              var fy = (((Math.sin((pile.seed + 2) * (s + 5) * 78.233) * 12345.6789) % 1) + 1) % 1;
              ctx.globalAlpha = alpha * sparkleAlpha * (0.45 + 0.35 * fy);
              ctx.fillStyle = "#ffffff";
              ctx.beginPath();
              ctx.arc((fx - 0.5) * w * 0.58, -h * (0.28 + fy * 0.46), 0.75, 0, Math.PI * 2);
              ctx.fill();
            }
          }
          ctx.restore();
        }
      }

      function drawBursts() {
        for (var i = 0; i < state.bursts.length; i++) {
          var particle = state.bursts[i];
          var progress = clamp(particle.age / particle.life, 0, 1);
          var alpha = (1 - progress) * clamp(particle.age / 0.06, 0, 1);
          if (alpha <= 0) continue;
          if (particle.kind === "twinkle") {
            var twinkle = 0.65 + 0.35 * Math.sin(particle.age * 22 + i);
            ctx.save();
            ctx.globalAlpha = alpha * twinkle;
            ctx.strokeStyle = "rgba(255,238,190,.95)";
            ctx.fillStyle = "rgba(255,244,214,.98)";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(particle.x - particle.size * 2, particle.y);
            ctx.lineTo(particle.x + particle.size * 2, particle.y);
            ctx.moveTo(particle.x, particle.y - particle.size * 2);
            ctx.lineTo(particle.x, particle.y + particle.size * 2);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          } else {
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.fillStyle = "rgba(246,251,255,.96)";
            ctx.beginPath();
            ctx.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }
      }

      function draw() {
        ctx.setTransform(geom.dpr, 0, 0, geom.dpr, 0, 0);
        ctx.clearRect(0, 0, geom.vw, geom.vh);
        drawParticles();
        drawCap();
        drawPiles();
        drawBursts();
      }

      function frame(now) {
        if (destroyed) return;
        var dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
        lastFrame = now;
        if (measure(false)) {
          if (particlesDirty || !state.particles.length) resetParticles();
          update(dt);
          draw();
        }
        raf = requestAnimationFrame(frame);
      }

      // ── wiring ────────────────────────────────────────────────────────

      capHit.addEventListener("pointerdown", onCapPointerDown, { passive: false });
      window.addEventListener("pointermove", onPointerMove, { passive: false });
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
      window.addEventListener("blur", onWindowBlur);
      window.addEventListener("resize", onWindowResize);
      document.addEventListener("pointerout", onPointerOut);
      if (typeof ResizeObserver === "function") {
        resizeObserver = new ResizeObserver(function () {
          lastMeasure = -1e9;
        });
        try {
          resizeObserver.observe(card);
          resizeObserver.observe(target.stack);
          var contentEl = card.closest("[data-conversation-content]");
          if (contentEl) resizeObserver.observe(contentEl);
        } catch (error) {
          /* optional */
        }
      }

      measure(true);
      lastFrame = typeof performance !== "undefined" ? performance.now() : Date.now();
      raf = requestAnimationFrame(frame);

      function destroy() {
        if (destroyed) return;
        destroyed = true;
        cancelAnimationFrame(raf);
        finishRoll();
        if (dragCandidate) {
          var dragged = findBall(dragCandidate.ballId);
          if (dragged && dragged.el) releaseCapture(dragged.el, dragCandidate.pointerId);
          dragCandidate = null;
        }
        if (resizeObserver) {
          try {
            resizeObserver.disconnect();
          } catch (error) {
            /* optional */
          }
        }
        capHit.removeEventListener("pointerdown", onCapPointerDown, { passive: false });
        window.removeEventListener("pointermove", onPointerMove, { passive: false });
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerCancel);
        window.removeEventListener("blur", onWindowBlur);
        window.removeEventListener("resize", onWindowResize);
        document.removeEventListener("pointerout", onPointerOut);
        if (layer.parentNode) layer.parentNode.removeChild(layer);
      }

      return {
        card: card,
        layer: layer,
        state: state,
        geom: geom,
        destroy: destroy,
        invalidateGeometry: function () {
          lastMeasure = -1e9;
          particlesDirty = true;
        }
      };
    }

    // ─────────────────────────────────────────────────────────────────────
    // Controller: keeps the composer markers and snow scene in sync with SPA
    // navigation and React re-renders.
    // ─────────────────────────────────────────────────────────────────────

    function createController() {
      var disposed = false;
      var observer = null;
      var pollTimer = 0;
      var scheduled = 0;
      var scene = null;
      var marks = {};
      var styleEl = null;

      function ensureStyle() {
        try {
          if (!styleEl || !styleEl.isConnected) {
            styleEl = document.getElementById(STYLE_ID);
            if (!styleEl) {
              styleEl = document.createElement("style");
              styleEl.id = STYLE_ID;
              (document.head || document.documentElement).appendChild(styleEl);
            }
          }
          if (styleEl.textContent !== CSS) styleEl.textContent = CSS;
        } catch (error) {
          /* styling is best effort */
        }
      }

      function removeMark(attr) {
        var node = marks[attr];
        if (node && node.removeAttribute) node.removeAttribute(attr);
        delete marks[attr];
      }

      function putMark(node, attr) {
        if (!node || !node.setAttribute) return;
        if (marks[attr] && marks[attr] !== node) removeMark(attr);
        if (!node.hasAttribute(attr)) node.setAttribute(attr, "1");
        marks[attr] = node;
      }

      function clearMarks() {
        removeMark(ATTR_STACK);
        removeMark(ATTR_INPUT);
        removeMark(ATTR_ROW);
      }

      function sync() {
        if (disposed) return;
        ensureStyle();
        if (!document.body) return;
        var target = findTargets();
        if (!target) {
          clearMarks();
          if (scene) {
            scene.destroy();
            scene = null;
          }
          return;
        }
        putMark(target.stack, ATTR_STACK);
        putMark(target.inputRoot, ATTR_INPUT);
        putMark(target.row, ATTR_ROW);
        if (scene && scene.card === target.card) return;
        if (scene) {
          scene.destroy();
          scene = null;
        }
        try {
          scene = createSnowScene(target);
        } catch (error) {
          scene = null;
          try {
            console.warn("[" + PACKAGE_ID + "] snow scene failed to start:", error);
          } catch (ignored) {
            /* ignore */
          }
        }
      }

      function scheduleSync(delay) {
        if (disposed || scheduled) return;
        scheduled = setTimeout(function () {
          scheduled = 0;
          sync();
        }, delay || 70);
      }

      function start() {
        ensureStyle();
        if (typeof MutationObserver === "function") {
          try {
            observer = new MutationObserver(function (mutations) {
              for (var i = 0; i < mutations.length; i++) {
                var target = mutations[i].target;
                if (target && target.nodeType === 1 && target.closest && target.closest(".dsh-snow-layer")) continue;
                scheduleSync(70);
                return;
              }
            });
            observer.observe(document.documentElement, { childList: true, subtree: true });
          } catch (error) {
            observer = null;
          }
        }
        sync();
        pollTimer = setInterval(sync, 700);
      }

      function dispose() {
        if (disposed) return;
        disposed = true;
        if (scheduled) {
          clearTimeout(scheduled);
          scheduled = 0;
        }
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = 0;
        }
        if (observer) {
          try {
            observer.disconnect();
          } catch (error) {
            /* ignore */
          }
          observer = null;
        }
        if (scene) {
          scene.destroy();
          scene = null;
        }
        clearMarks();
      }

      return {
        start: start,
        sync: sync,
        dispose: dispose,
        getScene: function () {
          return scene;
        }
      };
    }

    // ─────────────────────────────────────────────────────────────────────
    // Plugin entry
    // ─────────────────────────────────────────────────────────────────────

    function apply(ctx) {
      if (typeof window === "undefined" || typeof document === "undefined") return;
      try {
        var previous = window[CONTROLLER_KEY];
        if (previous && typeof previous.dispose === "function") previous.dispose();
      } catch (error) {
        /* replace stale instance */
      }
      var controller = createController();
      window[CONTROLLER_KEY] = controller;
      controller.start();

      var dispose = function () {
        if (window[CONTROLLER_KEY] === controller) {
          try {
            delete window[CONTROLLER_KEY];
          } catch (error) {
            window[CONTROLLER_KEY] = null;
          }
        }
        controller.dispose();
      };
      if (ctx && typeof ctx.on === "function") {
        try {
          ctx.on("dispose", dispose);
        } catch (error) {
          /* cordis will call the returned disposer below */
        }
      }
      return dispose;
    }

    exports.inject = [];
    exports.apply = apply;
    exports.__test = {
      CSS: CSS,
      MAX_DEPTH: MAX_DEPTH,
      START_DEPTH: START_DEPTH,
      MIN_ROLL_DEPTH: MIN_ROLL_DEPTH,
      ROLL_MIN_R: ROLL_MIN_R,
      ROLL_MAX_R: ROLL_MAX_R,
      SNOW_PICKUP_RATE: SNOW_PICKUP_RATE,
      SNOW_PACKING: SNOW_PACKING,
      CAP_BINS: CAP_BINS,
      DRAG_THRESHOLD: DRAG_THRESHOLD,
      BALL_LIMIT: BALL_LIMIT,
      PILE_LIMIT: PILE_LIMIT,
      SNOWMAN_LIMIT: SNOWMAN_LIMIT,
      snowballContactHalfWidth: snowballContactHalfWidth,
      snowballRadiusFromCollected: snowballRadiusFromCollected,
      collectSnowFromCap: collectSnowFromCap,
      collectSnowAlongPath: collectSnowAlongPath,
      nextSnowDepth: nextSnowDepth,
      snowballsStackOnTop: snowballsStackOnTop,
      buildSnowballSvg: buildSnowballSvg,
      ballRestCenter: ballRestCenter,
      snowmanSpec: snowmanSpec,
      clamp: clamp,
      clampCenterX: clampCenterX,
      findWorkspaceRowNode: findWorkspaceRowNode,
      buildSnowmanSvg: buildSnowmanSvg
    };

    return module.exports;
  }
});
