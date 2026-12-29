export async function run({ send, evaluate, waitFor, sleep, screenshot, logs }) {
  await send('Emulation.setEmulatedMedia', {
    media: 'screen',
    features: [{ name: 'prefers-color-scheme', value: 'dark' }],
  })
  await send('Page.reload', { ignoreCache: true })
  await sleep(2600)
  await evaluate(`(() => {
    for (const button of document.querySelectorAll('button')) {
      if ((button.innerText || '').trim() === '继续') { button.click(); break }
    }
  })()`)
  await waitFor(`Boolean(document.querySelector('[role="dialog"] button[aria-label="关闭"]'))`, 6000)
  await evaluate(`document.querySelector('[role="dialog"] button[aria-label="关闭"]').click()`)
  await waitFor(`!document.querySelector('[role="dialog"]')`, 4000)
  await waitFor(`(() => {
    const c = window.__dshInputBoxStylingController
    const s = c && c.getScene && c.getScene()
    return Boolean(s && s.geom.ready)
  })()`, 6000)

  const getState = () => evaluate(`(() => {
    const scene = window.__dshInputBoxStylingController.getScene()
    const s = scene.state
    const g = scene.geom
    const layer = scene.layer
    const inset = Math.max(7, g.corner * 0.42)
    const span = Math.max(0, g.right - g.left - 2 * inset)
    const capSum = Array.from(s.cap).reduce((a, b) => a + b, 0)
    return {
      depth: s.depth,
      maxCap: Math.max.apply(null, Array.from(s.cap)),
      minCap: Math.min.apply(null, Array.from(s.cap)),
      capArea: span > 0 ? capSum * span / s.cap.length : 0,
      capConsumed: s.capConsumed,
      geom: g,
      balls: s.balls.map(b => ({
        id: b.id, x: b.x, y: b.y, r: b.r, state: b.state,
        snowFromCap: b.snowFromCap || 0,
        cls: b.el ? b.el.className : '',
      })),
      piles: s.piles.filter(p => !p.leaving).length,
      snowmen: s.snowmen.map(m => {
        const style = getComputedStyle(m.el)
        const body = m.el.querySelector('.dsh-snow-body-sphere')
        const head = m.el.querySelector('.dsh-snow-head-sphere')
        const bb = body ? body.getBoundingClientRect() : null
        const hb = head ? head.getBoundingClientRect() : null
        return {
          id: m.id,
          x: m.x,
          left: m.left,
          top: m.top,
          width: m.spec.width,
          height: m.spec.height,
          spec: {
            bodyR: m.spec.bodyR, headR: m.spec.headR,
            bodyScale: m.spec.bodyScale, headScale: m.spec.headScale,
          },
          bodyRadius: bb ? bb.width / 2 : null,
          headRadius: hb ? hb.width / 2 : null,
          animation: style.animationName,
          duration: style.animationDuration,
          animations: m.el.getAnimations().length,
          animationStates: m.el.getAnimations().map(a => a.playState),
        }
      }),
      ballDom: layer.querySelectorAll('[data-dsh-snow-ball]').length,
      snowmanDom: layer.querySelectorAll('.dsh-snowman').length,
      pointer: s.pointer ? { x: s.pointer.x, y: s.pointer.y } : null,
    }
  })()`)

  const pupils = () => evaluate(`Array.from(document.querySelectorAll('.dsh-snowman .dsh-snow-pupil')).map(p => ({
    cx: parseFloat(p.getAttribute('cx')),
    cy: parseFloat(p.getAttribute('cy')),
    id: p.closest('.dsh-snow-eye').getAttribute('data-dsh-snow-eye'),
  }))`)

  async function move(x, y, pressed = false) {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: pressed ? 'left' : 'none',
      buttons: pressed ? 1 : 0,
    })
    await sleep(24)
  }
  async function press(x, y) {
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1,
    })
    await sleep(24)
  }
  async function release(x, y) {
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1,
    })
    await sleep(45)
  }
  async function click(x, y) {
    await move(x, y)
    await press(x, y)
    await release(x, y)
  }

  const results = {}
  const initial = await getState()
  const groundY = initial.geom.groundY
  results.initial = initial

  async function resetCap(depth = 8) {
    await evaluate(`window.__dshInputBoxStylingController.getScene().state.cap.fill(${depth})`)
    await sleep(110)
  }
  async function rollBall(x0, travel, steps = 10) {
    await move(x0, groundY - 2)
    for (let i = 1; i <= steps; i++) await move(x0 + (travel * i) / steps, groundY - 2)
    await move(x0 + travel, 560)
    await sleep(160)
  }

  // ── 1. Rolling is slow, eats the cap, and collapses only at a 60px diameter ──
  await resetCap(8)
  const beforeRoll = await getState()
  await move(620, groundY - 2)
  for (let i = 1; i <= 12; i++) await move(620 + i * 42, groundY - 2)
  await sleep(60)
  const firstSwipe = await getState()
  const firstRolling = firstSwipe.balls.find(b => b.state === 'rolling')
  results.firstSwipe = {
    radius: firstRolling ? firstRolling.r : null,
    diameter: firstRolling ? firstRolling.r * 2 : null,
    snowFromCap: firstRolling ? firstRolling.snowFromCap : null,
    capAreaBefore: beforeRoll.capArea,
    capAreaAfter: firstSwipe.capArea,
    capConsumed: firstSwipe.capConsumed - beforeRoll.capConsumed,
    pilesBefore: beforeRoll.piles,
    pilesAfter: firstSwipe.piles,
    balls: firstSwipe.balls,
  }
  await screenshot('tools/artifacts/snow-roll-v2.png')

  const pilesBeforeAuto = firstSwipe.piles
  let collapsed = false
  let moves = 0
  let maxRollingRadius = firstRolling ? firstRolling.r : 0
  let autoState = firstSwipe
  while (!collapsed && moves < 90) {
    await move(moves % 2 === 0 ? 1140 : 630, groundY - 2)
    moves += 1
    const current = await getState()
    const rolling = current.balls.find(b => b.state === 'rolling')
    if (rolling) maxRollingRadius = Math.max(maxRollingRadius, rolling.r)
    if (current.piles > pilesBeforeAuto) {
      collapsed = true
      autoState = current
    }
  }
  await move(400, 640)
  await sleep(430)
  const afterAuto = await getState()
  results.autoCollapse = {
    collapsed,
    moves,
    maxRollingRadius,
    maxDiameter: maxRollingRadius * 2,
    pilesBefore: pilesBeforeAuto,
    pilesAfter: autoState.piles,
    capAfter: autoState.capArea,
    ok: collapsed && maxRollingRadius <= 30.0001 && moves > 1,
  }
  results.afterAutoCollapse = afterAuto
  results.firstSwipe.ok = Boolean(
    firstRolling &&
    firstRolling.r > 10 &&
    firstRolling.r < 28 &&
    firstSwipe.piles === beforeRoll.piles &&
    firstRolling.snowFromCap > 0 &&
    firstSwipe.capArea < beforeRoll.capArea - 100
  )

  // ── 2. A resting ball is a true circle and can be clicked to collapse ──
  await resetCap(8)
  await rollBall(640, 110, 10)
  const beforeClick = await getState()
  const manualBall = beforeClick.balls.slice(-1)[0]
  results.ballVisual = await evaluate(`(() => {
    const scene = window.__dshInputBoxStylingController.getScene()
    const ball = scene.state.balls.find(b => b.id === ${manualBall ? manualBall.id : 0})
    if (!ball || !ball.el) return null
    const el = ball.el
    const style = getComputedStyle(el)
    const circle = el.querySelector('svg circle')
    const cr = circle ? circle.getBoundingClientRect() : null
    return {
      modelRadius: ball.r,
      styleWidth: style.width,
      styleHeight: style.height,
      circleCount: el.querySelectorAll(':scope > svg > circle').length,
      hasSvg: Boolean(el.querySelector(':scope > svg')),
      border: circle ? circle.getAttribute('r') + '/' + circle.getAttribute('stroke-width') : null,
      circleVisualDiameter: cr ? cr.width : null,
      borderRadius: style.borderRadius,
      backgroundImage: style.backgroundImage,
      boxShadow: style.boxShadow,
    }
  })()`)
  results.ballVisualOk = Boolean(
    results.ballVisual &&
    results.ballVisual.hasSvg &&
    results.ballVisual.circleCount === 1 &&
    Math.abs(results.ballVisual.circleVisualDiameter * (50 / 48.4) / 2 - results.ballVisual.modelRadius) < 0.2 &&
    Math.abs(parseFloat(results.ballVisual.styleWidth) / 2 - results.ballVisual.modelRadius) < 0.05 &&
    results.ballVisual.borderRadius === '50%'
  )
  await click(manualBall.x, manualBall.y)
  await sleep(480)
  const afterClick = await getState()
  results.clickCollapse = {
    ok: !afterClick.balls.some(b => b.id === manualBall.id) && afterClick.piles > beforeClick.piles,
    beforeBall: { id: manualBall.id, x: manualBall.x, y: manualBall.y, r: manualBall.r },
    pilesBefore: beforeClick.piles,
    pilesAfter: afterClick.piles,
  }
  await move(380, 620)
  await sleep(180)

  // ── 3. Only release after touching from above turns two balls into a snowman ──
  await resetCap(8)
  await rollBall(620, 110, 10)
  await rollBall(840, 140, 11)
  await sleep(160)
  const beforePair = await getState()
  const pair = beforePair.balls.slice(-2)
  results.pair = pair.map(x => ({ id: x.id, x: x.x, y: x.y, r: x.r, state: x.state }))
  let nonTouching = null
  let staged = null
  let heldAboveB = null
  let afterRelease = null
  if (pair.length === 2) {
    const a = pair[0]
    const b = pair[1]
    const farX = Math.min(initial.geom.right - a.r - 8, b.x + b.r + a.r + 32)
    const aboveY = b.y - b.r - a.r - 26
    await move(a.x, a.y)
    await press(a.x, a.y)
    for (let i = 1; i <= 8; i++) {
      await move(a.x + ((farX - a.x) * i) / 8, a.y + ((aboveY - a.y) * i) / 8, true)
    }
    await release(farX, aboveY)
    await sleep(450)
    const dropped = await getState()
    const aDropped = dropped.balls.find(x => x.id === a.id)
    nonTouching = {
      snowmenBefore: beforePair.snowmen.length,
      snowmenAfter: dropped.snowmen.length,
      ballsAfter: dropped.balls.map(x => ({ id: x.id, x: x.x, y: x.y, r: x.r, state: x.state })),
      aState: aDropped ? aDropped.state : null,
      aX: aDropped ? aDropped.x : null,
      ok: dropped.snowmen.length === beforePair.snowmen.length && Boolean(aDropped && aDropped.state === 'rest'),
    }
    if (aDropped) {
      await move(aDropped.x, aDropped.y)
      await press(aDropped.x, aDropped.y)
      const upY = b.y - b.r - a.r - 34
      for (let i = 1; i <= 10; i++) {
        await move(aDropped.x + ((b.x - aDropped.x) * i) / 10, aDropped.y + ((upY - aDropped.y) * i) / 10, true)
      }
      const above = await getState()
      const aAbove = above.balls.find(x => x.id === a.id)
      heldAboveB = {
        a: aAbove ? { x: aAbove.x, y: aAbove.y, r: aAbove.r, state: aAbove.state, cls: aAbove.cls } : null,
        expected: { x: b.x, y: upY },
        snowmen: above.snowmen.length,
      }
      let snap = null
      for (let y = upY + 2; y <= b.y + 14; y += 2) {
        await move(b.x, y, true)
        const cur = await getState()
        const held = cur.balls.find(x => x.id === a.id)
        if (held && held.state === 'dragging' && /is-stacking/.test(held.cls)) {
          snap = {
            pointerY: y,
            held: { x: held.x, y: held.y, r: held.r, state: held.state, cls: held.cls },
            expected: { x: b.x, y: b.y - b.r - a.r },
            snowmen: cur.snowmen.length,
          }
          break
        }
      }
      await sleep(320)
      const held = await getState()
      const heldBall = held.balls.find(x => x.id === a.id)
      staged = {
        snap,
        heldAfterWait: heldBall
          ? { x: heldBall.x, y: heldBall.y, r: heldBall.r, state: heldBall.state, cls: heldBall.cls }
          : null,
        snowmenDuringHold: held.snowmen.length,
      }
      const releaseY = snap ? snap.pointerY : upY
      await release(b.x, releaseY)
      await sleep(85)
      afterRelease = await getState()
    }
  }
  results.nonTouchingDrop = nonTouching
  results.heldAboveB = heldAboveB
  results.stagedMagnet = staged
  results.releaseAssembly = {
    snowmenAfter: afterRelease ? afterRelease.snowmen : null,
    ballsAfter: afterRelease ? afterRelease.balls.map(x => ({ id: x.id, x: x.x, y: x.y, r: x.r, state: x.state })) : null,
    animationRunning: afterRelease ? afterRelease.snowmen.some(m => m.animations > 0) : false,
  }
  const newSnowman =
    afterRelease && afterRelease.snowmen.length === beforePair.snowmen.length + 1
      ? afterRelease.snowmen[afterRelease.snowmen.length - 1]
      : null
  results.releaseAssembly.snowman = newSnowman
  results.releaseAssembly.ok = Boolean(
    nonTouching &&
    nonTouching.ok &&
    staged &&
    staged.snap &&
    Math.abs(staged.snap.held.x - staged.snap.expected.x) < 0.01 &&
    Math.abs(staged.snap.held.y - staged.snap.expected.y) < 0.01 &&
    staged.heldAfterWait &&
    staged.heldAfterWait.state === 'dragging' &&
    staged.snowmenDuringHold === beforePair.snowmen.length &&
    newSnowman &&
    newSnowman.animation === 'dsh-snowman-pop' &&
    newSnowman.animations > 0 &&
    afterRelease.balls.every(x => x.id !== pair[0].id && x.id !== pair[1].id)
  )

  await waitFor(`Array.from(document.querySelectorAll('.dsh-snowman')).every(m => m.getAnimations().every(a => a.playState !== 'running'))`, 3000)
  await sleep(60)
  const afterPop = await getState()
  const settledSnowman = newSnowman
    ? afterPop.snowmen.find(m => m.id === newSnowman.id)
    : null
  results.proportions = {
    basePop: settledSnowman,
    lowerBallRadius: pair.length === 2 ? pair[1].r : null,
    upperBallRadius: pair.length === 2 ? pair[0].r : null,
    ok: Boolean(
      settledSnowman &&
      pair.length === 2 &&
      Math.abs(settledSnowman.spec.bodyR - pair[1].r) < 1e-6 &&
      Math.abs(settledSnowman.spec.headR - pair[0].r) < 1e-6 &&
      Math.abs(settledSnowman.spec.bodyScale - pair[1].r / 34) < 1e-6 &&
      Math.abs(settledSnowman.spec.headScale - pair[0].r / 23) < 1e-6 &&
      Math.abs(settledSnowman.bodyRadius - pair[1].r) < 0.2 &&
      Math.abs(settledSnowman.headRadius - pair[0].r) < 0.2 &&
      settledSnowman.animationStates.every(state => state !== 'running')
    ),
  }

  // ── 4. Bounce / Q-pop on the new snowman ──
  results.bounce = {
    animationName: newSnowman ? newSnowman.animation : null,
    animationDuration: newSnowman ? newSnowman.duration : null,
    hadRunningAnimations: Boolean(newSnowman && newSnowman.animations > 0),
    ok: Boolean(
      newSnowman &&
      newSnowman.animation === 'dsh-snowman-pop' &&
      newSnowman.animations > 0 &&
      parseFloat(newSnowman.duration) > 0.3
    ),
  }

  // ── 5. Snowman pupils follow the cursor ──
  const eyeBox = await evaluate(`(() => {
    const eye = document.querySelector('.dsh-snowman .dsh-snow-eye')
    const r = eye.getBoundingClientRect()
    return { left: r.left, top: r.top, width: r.width, height: r.height }
  })()`)
  await move(eyeBox.left - 170, eyeBox.top - 90)
  const lookLeftUp = await pupils()
  await move(eyeBox.left + eyeBox.width + 220, eyeBox.top + 110)
  const lookRightDown = await pupils()
  results.eyes = {
    leftUp: lookLeftUp,
    rightDown: lookRightDown,
    ok:
      lookLeftUp.length === 2 &&
      lookRightDown.length === 2 &&
      lookLeftUp.every(p => p.cx < -1.5 && p.cy < -0.6) &&
      lookRightDown.every(p => p.cx > 1.5 && p.cy > 0.6),
  }

  // ── 6. The snow cap can never exceed 8px, even after the sim clock advances ──
  await evaluate(`window.__dshInputBoxStylingController.getScene().state.cap.fill(20)`)
  await sleep(180)
  const capNow = await getState()
  results.cap = {
    depth: capNow.depth,
    minCap: capNow.minCap,
    maxCap: capNow.maxCap,
    maxAllowed: 8,
    ok: capNow.maxCap <= 8 + 1e-9 && capNow.depth <= 8 + 1e-9,
  }

  results.final = await getState()
  results.logs = logs
  console.log(JSON.stringify(results, null, 2))
  await screenshot('tools/artifacts/interaction-test-v2.png')
}
