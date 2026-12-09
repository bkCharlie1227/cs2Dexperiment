/* ==========================================================================
   天啟 (APOCALYPSE) ABILITY RUNTIME, CLONE AI & VISUAL OVERLAYS
   ========================================================================== */
   import {
    world,
    matchState,
    c4State,
    mouse,
    TORSO_RADIUS,
    HEAD_RADIUS,
    HEAD_OFFSET,
    APOCALYPSE_ABILITIES,
    APOCALYPSE_ABILITY_ORDER,
    APOCALYPSE_ABILITY_META,
    APOCALYPSE_CAST_GAP_SEC,
    apocalypseState,
    isApocalypseMode,
    getApocalypseLevel,
    getPlayerEquippedAbilities,
    getActivePlayerAbilityKey,
    cyclePlayerActiveAbility,
    rnd,
    normalizeAngle,
    audio,
    showAnnouncerBanner,
    getEquippedSkinId
} from './state.js';
import {
    checkWallCollision,
    getMapLineOfSight,
    hasThickWallBetween,
    isInsideSmoke,
    isPointInFire,
    isPointVisibleToTeam
} from './js-map-physics/map-physics.js';
import { WEAPONS } from './combat-match/weapon-behavior.js';
import {
    syncSixthSenseIntel,
    scanApocalypseCloneSensors
} from './bot/bot-sensor.js';
import {
    getBotApocalypseAbilityKey,
    getBotApocalypseStance,
    selectBotApocalypseDecision,
    onEvoApocalypseAbilityCast,
    recordApocalypseAbilityEvent,
    selectBotApocalypseCounterGene,
    onEvoApocalypseCounterStart,
    isGoldApexBot
} from './bot/bot-evolution.js';

let nextCloneId = 9000;

function playApocalypseCastSound(abilityKey) {
    if (!audio || audio.muted) return;
    audio.init();
    if (!audio.ctx) return;
    const sfxScale = audio.getEffectiveSfxGain ? audio.getEffectiveSfxGain() : 0.8;
    if (sfxScale <= 0.001) return;

    const freqMap = {
        SIXTH_SENSE: [520, 1040],
        ADRENALINE: [440, 880],
        PRIME_UTILITY: [660, 990],
        SHADOW_CLONE: [360, 540],
        HUNTER_INSTINCT: [780, 1240]
    };
    const [f1, f2] = freqMap[abilityKey] || [520, 960];
    const now = audio.ctx.currentTime;

    [f1, f2].forEach((freq, idx) => {
        const osc = audio.ctx.createOscillator();
        const gain = audio.ctx.createGain();
        osc.type = idx === 0 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.06);
        osc.frequency.exponentialRampToValueAtTime(freq * 1.18, now + idx * 0.06 + 0.16);
        gain.gain.setValueAtTime(0.24 * sfxScale, now + idx * 0.06);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.06 + 0.18);
        osc.connect(gain);
        gain.connect(audio.ctx.destination);
        osc.start(now + idx * 0.06);
        osc.stop(now + idx * 0.06 + 0.19);
    });
}

export function enforceHunterAWPCap(entity, now = world.gameTime) {
    if (!entity || (entity.hunterInstinctUntil || 0) <= now) return;
    if (entity.getEquippedKey?.() !== "AWP") return;

    const awpDur = APOCALYPSE_ABILITY_META.HUNTER_INSTINCT.awpDuration ?? 0.5;
    const awpCap = (entity.hunterInstinctCastAt || now) + awpDur;
    if (entity.hunterInstinctUntil > awpCap) {
        entity.hunterInstinctUntil = awpCap;
    }
    if (entity.hunterInstinctUntil <= now) {
        entity.hunterInstinctUntil = 0;
        entity.hunterInstinctCastAt = 0;
    }
}

/* ==========================================================================
   SHADOW CLONE ENTITY (100 HP / 100 ARMOR, MOVES, SHARES VISION, NO KILLS)
   ========================================================================== */
   function createShadowClone(owner, spawnX, spawnY, moveAngle) {
    const wepKey = owner.getEquippedKey ? owner.getEquippedKey() : (owner.primaryKey || owner.secondaryKey || "USP");
    const duration = APOCALYPSE_ABILITY_META.SHADOW_CLONE.duration ?? 3.0;
    const clonedSkins = owner.activeWeaponSkins ? { ...owner.activeWeaponSkins } : {};
    if (owner === world.player && wepKey && !clonedSkins[wepKey]) {
        const eqSkin = getEquippedSkinId(wepKey);
        if (eqSkin) clonedSkins[wepKey] = eqSkin;
    }

    return {
        id: ++nextCloneId,
        name: owner.name,
        team: owner.team,
        owner,
        isBot: true,
        isApocalypseClone: true,
        archetype: owner.archetype || "ANCHOR",
        x: spawnX,
        y: spawnY,
        vx: 0,
        vy: 0,
        radius: TORSO_RADIUS,
        angle: moveAngle,
        moveAngle,
        health: 100,
        armor: 100,
        hasHelmet: true,
        hasC4: Boolean(owner.hasC4 && !c4State.isPlanted),
        isDead: false,
        fadingOut: false,
        fadeAlpha: 1.0,
        fadeDuration: 0.55,
        spawnTime: world.gameTime,
        expiresAt: world.gameTime + duration,
        blindTimer: 0,
        isMoving: true,
        isSilentWalking: false,
        isScoped: false,
        scopeLevel: 0,
        stanceProgress: owner.stanceProgress || 0,
        lastShotTime: -99,
        visionScanThrottle: 0,
        turnTimer: 0.45 + rnd() * 0.55,
        equippedKey: wepKey,
        activeWeaponSkins: clonedSkins,
        getEquippedKey() {
            return this.equippedKey || "USP";
        },
        getWeapon() {
            return WEAPONS[this.equippedKey] || WEAPONS.USP;
        },
        getTorsoHitbox() {
            return { x: this.x, y: this.y, radius: TORSO_RADIUS };
        },
        getHeadHitbox() {
            return {
                x: this.x + Math.cos(this.angle) * HEAD_OFFSET,
                y: this.y + Math.sin(this.angle) * HEAD_OFFSET,
                radius: HEAD_RADIUS
            };
        },
        takeDamage(amount, attacker, isHeadshot) {
            if (this.isDead || this.fadingOut) return false;
            const wep = attacker?.getWeapon ? attacker.getWeapon() : WEAPONS.AK47;
            let actualDmg = amount;
            if (isHeadshot) {
                actualDmg = amount * (wep.hsMult || 4.0);
                if (this.hasHelmet) {
                    actualDmg *= (wep.helmetPen || 0.75);
                    if (this.armor > 0) this.armor = Math.max(0, this.armor - 20);
                }
            } else if (this.armor > 0) {
                const armorPen = wep.armorPen || 0.7;
                const absorbed = amount * (1 - armorPen);
                actualDmg = amount * armorPen;
                this.armor = Math.max(0, this.armor - absorbed * 0.8);
            }

            this.health -= actualDmg;

            if (owner?.isBot && attacker && attacker.team !== owner.team) {
                recordApocalypseAbilityEvent(owner, 'CLONE_BAITED_HIT', {
                    damage: actualDmg,
                    killed: this.health <= 0
                });
            }

            if (attacker === world.player) {
                if (isHeadshot) audio.playHeadshotDing();
                else audio.playHitTick();
                if (Number.isFinite(mouse.worldX) && Number.isFinite(mouse.worldY)) {
                    world.hitmarkers.push({ x: mouse.worldX, y: mouse.worldY, life: 0.25, isHeadshot: Boolean(isHeadshot) });
                }
            }

            // Gradual fade-out on death; NEVER awards kills, deaths, money, or killfeed credit
            if (this.health <= 0) {
                this.health = 0;
                this.fadingOut = true;
                this.fadeStartTime = world.gameTime;
                for (let p = 0; p < 6; p++) {
                    if (world.particles.length >= 135) break;
                    world.particles.push({
                        x: this.x,
                        y: this.y,
                        vx: (rnd() - 0.5) * 90,
                        vy: (rnd() - 0.5) * 90,
                        color: "rgba(192, 132, 252, 0.75)",
                        size: 3 + rnd() * 3,
                        life: 0.4,
                        maxLife: 0.4,
                        isSmoke: true
                    });
                }
                return true;
            }
            return false;
        }
    };
}

function spawnTwoShadowClones(caster, stance = "BAIT_CROSSFIRE") {
    const baseAng = caster.angle || 0;
    const offsets = [Math.PI / 2, -Math.PI / 2];
    const spreadAngles = stance === "FLANK_DECOY"
        ? [1.05, -1.05]
        : (stance === "ESCAPE_SCREEN" ? [0.15, -0.15] : [0.35, -0.35]);

    for (let i = 0; i < offsets.length; i++) {
        const sideAng = normalizeAngle(baseAng + offsets[i]);
        let sx = caster.x;
        let sy = caster.y;

        for (const dist of [46, 34, 24]) {
            const cx = caster.x + Math.cos(sideAng) * dist;
            const cy = caster.y + Math.sin(sideAng) * dist;
            if (!checkWallCollision(cx, cy, TORSO_RADIUS + 2)) {
                sx = cx;
                sy = cy;
                break;
            }
        }

        const roamAng = normalizeAngle(baseAng + spreadAngles[i]);
        apocalypseState.clones.push(createShadowClone(caster, sx, sy, roamAng));
    }
}
function findOpenCloneAngle(cl) {
    const base = cl.moveAngle || 0;
    for (let k = 1; k <= 8; k++) {
        const cand = normalizeAngle(base + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 4));
        if (!checkWallCollision(cl.x + Math.cos(cand) * 28, cl.y + Math.sin(cand) * 28, cl.radius + 2)) {
            return cand;
        }
    }
    return normalizeAngle(base + Math.PI);
}

function playAbilitySwitchTick() {
    if (!audio || audio.muted) return;
    audio.init();
    if (!audio.ctx) return;
    const sfxScale = audio.getEffectiveSfxGain ? audio.getEffectiveSfxGain() : 0.8;
    if (sfxScale <= 0.001) return;

    const now = audio.ctx.currentTime;
    const osc = audio.ctx.createOscillator();
    const gain = audio.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(860, now);
    osc.frequency.exponentialRampToValueAtTime(1240, now + 0.045);
    gain.gain.setValueAtTime(0.14 * sfxScale, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(gain);
    gain.connect(audio.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.055);
}

// Gives every bot its 1 preset title ability + (level - 1) random distinct extra abilities (max 5)
export function ensureBotApocalypseAbilities(bot) {
    if (!bot || !bot.isBot) return [];
    const curRound = matchState.roundNumber || 1;
    const targetCount = getApocalypseLevel();

    if (Array.isArray(bot.apocalypseAbilities) &&
        bot._apocLoadoutRound === curRound &&
        bot.apocalypseAbilities.length === targetCount) {
        return bot.apocalypseAbilities;
    }

    const presetKey = getBotApocalypseAbilityKey(bot) || APOCALYPSE_ABILITIES.HUNTER_INSTINCT;
    const loadout = [presetKey];

    if (targetCount > 1) {
        const pool = APOCALYPSE_ABILITY_ORDER.filter(k => k !== presetKey);
        for (let i = pool.length - 1; i > 0; i--) {
            const j = Math.floor(rnd() * (i + 1));
            [pool[i], pool[j]] = [pool[j], pool[i]];
        }
        for (let i = 0; i < pool.length && loadout.length < targetCount; i++) {
            loadout.push(pool[i]);
        }
    }

    bot.apocalypseAbilities = loadout;
    bot._apocLoadoutRound = curRound;
    if (!bot.apocalypseUsedAbilities) bot.apocalypseUsedAbilities = {};
    return loadout;
}

/* ==========================================================================
   ABILITY ACTIVATION (PLAYER SPACEBAR, [F] CYCLE, 5s GAP & BOT CAST)
   ========================================================================== */
   export function activateApocalypseAbility(caster, abilityKey, triggerReason = "MANUAL", stanceObj = null) {
    if (!isApocalypseMode() || !caster || caster.isDead || caster.isApocalypseClone) return false;
    if (matchState.roundPhase !== "COMBAT") return false;

    const now = world.gameTime;
    // 5-second global post-cast gap before this character can cast another ability
    if ((caster.apocalypseCooldownUntil || 0) > now) return false;

    if (!caster.apocalypseUsedAbilities) caster.apocalypseUsedAbilities = {};
    if (caster.apocalypseUsedAbilities[abilityKey]) return false;

    const meta = APOCALYPSE_ABILITY_META[abilityKey];
    if (!meta) return false;

    const isPractice = world.gameMode === "PRACTICE";
    caster.apocalypseCooldownUntil = now + (isPractice ? 0.5 : APOCALYPSE_CAST_GAP_SEC);

    if (!isPractice) {
        caster.apocalypseUsedAbilities[abilityKey] = true;

        if (!Array.isArray(apocalypseState.usedByEntityId[caster.id])) {
            apocalypseState.usedByEntityId[caster.id] = [];
        }
        apocalypseState.usedByEntityId[caster.id].push(abilityKey);

        if (caster === world.player) {
            if (!apocalypseState.playerUsedAbilities.includes(abilityKey)) {
                apocalypseState.playerUsedAbilities.push(abilityKey);
            }
            const equipped = getPlayerEquippedAbilities();
            const allSpent = equipped.every(k => Boolean(caster.apocalypseUsedAbilities[k]));
            caster.apocalypseUsedThisRound = allSpent;
            apocalypseState.playerUsedThisRound = allSpent;
        } else {
            const botList = ensureBotApocalypseAbilities(caster);
            caster.apocalypseUsedThisRound = botList.every(k => Boolean(caster.apocalypseUsedAbilities[k]));
        }
    }

    caster.apocalypseActivePopup = {
        abilityKey,
        name: meta.name,
        color: meta.color,
        startTime: now
    };

    if (abilityKey === APOCALYPSE_ABILITIES.SIXTH_SENSE) {
        const dur = meta.duration ?? 3.0;
        apocalypseState.sixthSenseUntilByTeam[caster.team] = Math.max(
            apocalypseState.sixthSenseUntilByTeam[caster.team] || 0,
            now + dur
        );
        caster.sixthSenseCastUntil = now + dur;
        syncSixthSenseIntel(caster.team);
    } else if (abilityKey === APOCALYPSE_ABILITIES.ADRENALINE) {
        caster.adrenalineUntil = now + (meta.duration ?? 2.0);
    } else if (abilityKey === APOCALYPSE_ABILITIES.PRIME_UTILITY) {
        caster.primeUtilityCharged = true;
    } else if (abilityKey === APOCALYPSE_ABILITIES.SHADOW_CLONE) {
        const cloneStance = stanceObj?.stance || "BAIT_CROSSFIRE";
        spawnTwoShadowClones(caster, cloneStance);
        // ESCAPE_SCREEN: nudge bot to counter-strafe/reposition while clones draw crosshair focus
        if (caster.isBot && cloneStance === "ESCAPE_SCREEN") {
            caster.combatCadenceState = "STRAFE";
            caster.counterStrafeDir = -(caster.counterStrafeDir || 1);
        }
    } else if (abilityKey === APOCALYPSE_ABILITIES.HUNTER_INSTINCT) {
        const isAWP = caster.getEquippedKey?.() === "AWP";
        const dur = isAWP ? (meta.awpDuration ?? 0.5) : (meta.duration ?? 1.0);
        caster.hunterInstinctCastAt = now;
        caster.hunterInstinctUntil = now + dur;
    }

    if (caster.isBot) {
        caster._apocActiveStance = stanceObj?.stance || null;
        if (abilityKey === APOCALYPSE_ABILITIES.ADRENALINE) {
            caster._adrenalineCastInHazard = Boolean(
                (caster.health || 100) <= 55 ||
                world.firePatches.some(f => f.life > 0.35 && isPointInFire(caster.x, caster.y, f, caster.radius + 20))
            );
        }
        onEvoApocalypseAbilityCast(caster, abilityKey, triggerReason, stanceObj);
    }

    playApocalypseCastSound(abilityKey);

    if (caster === world.player || caster.team === world.playerTeam) {
        showAnnouncerBanner(`天啟異能：${meta.name}`, `${caster.name} 啟動了 ${meta.name}!`, caster.team);
    } else if (abilityKey === APOCALYPSE_ABILITIES.SIXTH_SENSE) {
        showAnnouncerBanner("敵方啟動 第六感", "你的位置已被敵方揭示 3 秒!", world.playerTeam);
    }

    return true;
}

export function handlePlayerCycleApocalypseAbility() {
    if (!isApocalypseMode()) return null;
    const player = world.player;
    if (!player || player.isDead) return null;
    const equipped = getPlayerEquippedAbilities();
    if (equipped.length <= 1) return equipped[0] || null;

    const prevKey = getActivePlayerAbilityKey();
    const nextKey = cyclePlayerActiveAbility(true);
    if (nextKey !== prevKey) {
        playAbilitySwitchTick();
    }
    return nextKey;
}

export function tryActivatePlayerApocalypseAbility() {
    if (!isApocalypseMode()) return false;
    const player = world.player;
    if (!player || player.isDead || matchState.roundPhase !== "COMBAT") return false;
    if ((player.apocalypseCooldownUntil || 0) > world.gameTime) return false;

    const used = player.apocalypseUsedAbilities || {};
    let activeKey = getActivePlayerAbilityKey();
    if (used[activeKey]) {
        activeKey = cyclePlayerActiveAbility(true);
        if (used[activeKey]) return false;
    }

    const castOk = activateApocalypseAbility(player, activeKey, "PLAYER_SPACE");
    if (castOk && world.gameMode !== "PRACTICE" && !player.apocalypseUsedThisRound) {
        cyclePlayerActiveAbility(true); // Auto-queue next ready ability for after the 5s gap
    }
    return castOk;
}

function buildBotApocalypseContext(bot, now) {
    const enemyTeam = bot.team === "CT" ? "T" : "CT";
    const myAlive = (bot.team === "CT" ? world.livingCT : world.livingT).length;
    const enemyAlive = (bot.team === "CT" ? world.livingT : world.livingCT).length;

    const visualTarget = (bot.targetEnemy && !bot.targetEnemy.isDead)
        ? bot.targetEnemy
        : ((bot.cachedPriorityEnemy && !bot.cachedPriorityEnemy.isDead) ? bot.cachedPriorityEnemy : null);
    const visualDist = visualTarget ? Math.hypot(visualTarget.x - bot.x, visualTarget.y - bot.y) : Infinity;
    const recentlyHit = Boolean(bot.lastHitBy && !bot.lastHitBy.isDead && (now - (bot.lastHitTime || -99)) < 1.35);
    const urgentAudio = Boolean(
        bot.lastHeardSound &&
        (now - bot.lastHeardSound.time) < 1.5 &&
        Math.hypot(bot.lastHeardSound.x - bot.x, bot.lastHeardSound.y - bot.y) < 420
    );
    const inContact = Boolean(visualTarget || recentlyHit || urgentAudio);

    // Fair observable counter-utility cues (enemy smoke blocking lane, inside smoke, or nearby enemy fire)
    const nearEnemyFire = world.firePatches.some(f =>
        f && f.life > 0.45 && f.owner && f.owner.team !== bot.team &&
        Math.hypot(f.x - bot.x, f.y - bot.y) <= (f.radius + 115) &&
        getMapLineOfSight(bot.x, bot.y, f.x, f.y)
    );
    const facingSmokeObstacle = Boolean(
        bot.blockingSmokeCloud ||
        bot.cachedSmokeEnemyTarget ||
        isInsideSmoke(bot.x, bot.y, 14)
    );

    // Fair observable counter-ability cues (enemy Sixth Sense broadcast, visible enemy clones, or visible enemy aura)
    const enemySixthSenseAlert = (apocalypseState.sixthSenseUntilByTeam?.[enemyTeam] || 0) > now;
    const seesEnemyBuffed = Boolean(
        visualTarget &&
        ((visualTarget.adrenalineUntil || 0) > now || (visualTarget.hunterInstinctUntil || 0) > now || visualTarget.primeUtilityCharged)
    );
    const seesEnemyClone = (apocalypseState.clones || []).some(cl =>
        cl && !cl.isDead && !cl.fadingOut && cl.team !== bot.team &&
        Math.hypot(cl.x - bot.x, cl.y - bot.y) <= 500 &&
        getMapLineOfSight(bot.x, bot.y, cl.x, cl.y)
    );

    const activeSituations = [];
    if (visualTarget) activeSituations.push('OPEN_DUEL');
    if (recentlyHit || (bot.health || 100) <= 58 || (inContact && myAlive < enemyAlive)) {
        activeSituations.push('OUTNUMBERED_PRESSURE');
    }
    if (nearEnemyFire || facingSmokeObstacle) {
        activeSituations.push('COUNTER_UTILITY');
    }
    if (enemySixthSenseAlert || seesEnemyBuffed || seesEnemyClone) {
        activeSituations.push('COUNTER_ABILITY');
    }
    if (c4State.isPlanted && (bot.team === "CT" || c4State.isBeingDefused || inContact)) {
        activeSituations.push('RETAKE_OBJECTIVE');
    }
    if (bot.isHoldingSiteGuard || bot.isHoldingCrossfire || bot.executePhase === "DEFEND_BOMB" ||
        (bot.team === "CT" && !c4State.isPlanted && inContact)) {
        activeSituations.push('SITE_HOLD');
    }
    if (bot.team === "T" && !c4State.isPlanted && (bot.executePhase === "BREACH" || bot.isApproachingSite || inContact)) {
        activeSituations.push('SITE_ATTACK');
    }
    if (activeSituations.length === 0 && (urgentAudio || (115 - matchState.roundTimer) >= 14.0)) {
        activeSituations.push('MID_ROUND_INFO');
    }

    return {
        activeSituations,
        visualTarget,
        visualDist,
        inContact,
        recentlyHit,
        isEmergencyContact: inContact && (bot.health || 100) <= 55,
        nearEnemyFire,
        facingSmokeObstacle
    };
}

function isAbilitySaneRightNow(bot, abilityKey, ctx, now) {
    if (abilityKey === APOCALYPSE_ABILITIES.SIXTH_SENSE) {
        // Hard guardrail: never stack Sixth Sense while a teammate's reveal is already active
        if ((apocalypseState.sixthSenseUntilByTeam?.[bot.team] || 0) > now + 0.4) return false;
        // Don't waste Sixth Sense in spawn freeze or with zero enemies left
        const enemyAlive = (bot.team === "CT" ? world.livingT : world.livingCT).length;
        return enemyAlive > 0 && (ctx.inContact || ctx.facingSmokeObstacle || ctx.activeSituations.includes('COUNTER_ABILITY') || ctx.activeSituations.includes('RETAKE_OBJECTIVE'));
    }

    if (abilityKey === APOCALYPSE_ABILITIES.HUNTER_INSTINCT) {
        // Hard guardrail: only cast when holding a loaded firearm with an actual visible target in range
        if (!ctx.visualTarget || bot.isReloading || (bot.equipTimer || 0) > 0) return false;
        const wep = bot.getWeapon ? bot.getWeapon() : null;
        if (!wep || ['knife', 'grenade', 'c4'].includes(wep.category)) return false;
        if ((bot.getCurrentClip?.() || 0) <= 0) return false;
        const isAWP = bot.getEquippedKey?.() === "AWP";
        if (isAWP && (bot.awpBoltTimer || 0) > 0.1) return false;
        const maxRange = isAWP && bot.isScoped ? 780 : 520;
        if (ctx.visualDist > maxRange) return false;

        // Follow-up stance filter: FINISHER_BURST prefers close/mid or tagged target
        const st = getBotApocalypseStance(bot, abilityKey)?.stance;
        if (st === 'FINISHER_BURST' && !ctx.isEmergencyContact && ctx.visualDist > 440 && (ctx.visualTarget.health || 100) >= 95) {
            return false;
        }
        return true;
    }

    if (abilityKey === APOCALYPSE_ABILITIES.PRIME_UTILITY) {
        if (bot.primeUtilityCharged) return false;
        const hasLethal = Boolean(bot.hasHE || bot.hasMolotov);
        const hasTactical = Boolean(bot.hasSmoke || bot.hasFlash);
        if (!hasLethal && !hasTactical) return false;

        // Respect learned stance preference when not in an emergency
        const st = getBotApocalypseStance(bot, abilityKey)?.stance;
        if (!ctx.isEmergencyContact && !bot.pendingUtilityThrow) {
            if (st === 'LETHAL_FLUSH' && !hasLethal) return false;
            if (st === 'EXECUTE_DENIAL' && !hasTactical) return false;
        }
        return Boolean(bot.pendingUtilityThrow || ctx.inContact || ctx.facingSmokeObstacle || ctx.activeSituations.includes('RETAKE_OBJECTIVE'));
    }

    if (abilityKey === APOCALYPSE_ABILITIES.ADRENALINE) {
        return Boolean(ctx.inContact || ctx.nearEnemyFire || ctx.activeSituations.includes('RETAKE_OBJECTIVE'));
    }

    if (abilityKey === APOCALYPSE_ABILITIES.SHADOW_CLONE) {
        return Boolean(ctx.inContact || ctx.activeSituations.includes('COUNTER_ABILITY') || ctx.activeSituations.includes('RETAKE_OBJECTIVE'));
    }

    return ctx.inContact;
}

/* ==========================================================================
   EVOLUTIONARY BOT TRIGGER EVALUATION (TACTICAL SITUATION × ABILITY BRAIN)
   ========================================================================== */
   export function evaluateBotApocalypseAbility(bot, dt) {
    if (world.gameMode === "PRACTICE" || !isApocalypseMode() || !bot || !bot.isBot || bot.isDead) return false;
    if (matchState.roundPhase !== "COMBAT" || bot.apocalypseUsedThisRound) return false;

    const now = world.gameTime;
    if ((bot.apocalypseCooldownUntil || 0) > now) return false;

    // Throttle evaluation to ~8Hz per bot for zero FPS impact
    bot._apocEvalThrottle = (bot._apocEvalThrottle || 0) - dt;
    if (bot._apocEvalThrottle > 0) return false;
    bot._apocEvalThrottle = 0.12;

    const abilities = ensureBotApocalypseAbilities(bot);
    if (!abilities.length) return false;

    const used = bot.apocalypseUsedAbilities || (bot.apocalypseUsedAbilities = {});
    const ctx = buildBotApocalypseContext(bot, now);
    if (ctx.activeSituations.length === 0) return false;

    const eligible = [];
    for (let i = 0; i < abilities.length; i++) {
        const aKey = abilities[i];
        if (used[aKey]) continue;
        if (isAbilitySaneRightNow(bot, aKey, ctx, now)) {
            eligible.push(aKey);
        }
    }
    if (eligible.length === 0) return false;

    const decision = selectBotApocalypseDecision(bot, eligible, ctx);
    if (!decision) return false;

    const gene = decision.stanceObj;
    const hpGate = gene?.hpThreshold ?? 100;
    if (!ctx.isEmergencyContact && hpGate < 100 && (bot.health || 100) > hpGate && decision.situation === 'OUTNUMBERED_PRESSURE') {
        return false;
    }

    const delaySec = gene?.castDelaySec ?? 0.06;
    if (delaySec > 0.05) {
        const timers = bot._apocTriggerTimers || (bot._apocTriggerTimers = {});
        timers[decision.abilityKey] = (timers[decision.abilityKey] || 0) + 0.12;
        if (timers[decision.abilityKey] < delaySec) {
            return false;
        }
        timers[decision.abilityKey] = 0;
    }

    return activateApocalypseAbility(bot, decision.abilityKey, decision.situation, gene);
}

/* ==========================================================================
   PER-TICK APOCALYPSE SIMULATION (SIXTH SENSE, CLONES, AWP CAP & FX)
   ========================================================================== */
export function applyBotAdrenalineBoost(bot, prevX, prevY) {
    if (!bot || bot.isDead || (bot.adrenalineUntil || 0) <= world.gameTime) return;
    const dx = bot.x - prevX;
    const dy = bot.y - prevY;
    if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return;

    // Base move = 1.0x; add +0.25x => +25% (1.25x total speed)
    const extraMult = Math.max(0, (APOCALYPSE_ABILITY_META.ADRENALINE.speedMult || 1.25) - 1.0);
    if (extraMult <= 0) return;

    const stepX = dx * extraMult;
    const stepY = dy * extraMult;
    if (!checkWallCollision(bot.x + stepX, bot.y, bot.radius)) bot.x += stepX;
    if (!checkWallCollision(bot.x, bot.y + stepY, bot.radius)) bot.y += stepY;
}

function findNearestCoverPoint(bot, threatX, threatY, maxDist = 140, requireThick = false) {
    const baseAng = Math.atan2(bot.y - threatY, bot.x - threatX);
    let bestPt = null;
    let bestDist = Infinity;

    for (let i = 0; i < 8; i++) {
        const ang = normalizeAngle(baseAng + (i * Math.PI) / 4);
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        for (let d = 55; d <= maxDist; d += 35) {
            const tx = bot.x + ca * d;
            const ty = bot.y + sa * d;
            if (checkWallCollision(tx, ty, bot.radius + 2)) break;
            const blocked = requireThick
                ? hasThickWallBetween(tx, ty, threatX, threatY)
                : !getMapLineOfSight(tx, ty, threatX, threatY);
            if (blocked) {
                if (d < bestDist) {
                    bestDist = d;
                    bestPt = { x: tx, y: ty };
                }
                break;
            }
        }
    }
    return bestPt;
}

function detectObservableEnemyAbilityThreat(bot, now) {
    const enemyTeam = bot.team === "CT" ? "T" : "CT";
    const enemies = enemyTeam === "CT" ? (world.livingCT || []) : (world.livingT || []);

    // 1. Visible enemy with Hunter's Instinct / Adrenaline / Prime Utility charge
    for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (!e || e.isDead) continue;
        const dist = Math.hypot(e.x - bot.x, e.y - bot.y);
        if (dist > 640 || !getMapLineOfSight(bot.x, bot.y, e.x, e.y)) continue;
        if (isInsideSmoke(e.x, e.y, 10) || isInsideSmoke(bot.x, bot.y, 10)) continue;

        if ((e.hunterInstinctUntil || 0) > now) {
            return { enemyAbility: APOCALYPSE_ABILITIES.HUNTER_INSTINCT, threatX: e.x, threatY: e.y, target: e };
        }
        if (e.primeUtilityCharged) {
            return { enemyAbility: APOCALYPSE_ABILITIES.PRIME_UTILITY, threatX: e.x, threatY: e.y, target: e };
        }
        if ((e.adrenalineUntil || 0) > now) {
            return { enemyAbility: APOCALYPSE_ABILITIES.ADRENALINE, threatX: e.x, threatY: e.y, target: e };
        }
    }

    // 2. Visible incoming 1.5x Prime Utility grenade or burning Prime Molotov
    for (let i = 0; i < (world.grenades || []).length; i++) {
        const g = world.grenades[i];
        if (!g || !g.isPrimeUtility || !g.owner || g.owner.team === bot.team) continue;
        if (Math.hypot(g.x - bot.x, g.y - bot.y) <= 360 && getMapLineOfSight(bot.x, bot.y, g.x, g.y)) {
            return { enemyAbility: APOCALYPSE_ABILITIES.PRIME_UTILITY, threatX: g.x, threatY: g.y, target: g.owner };
        }
    }

    // 3. Observable Shadow Clone bait (multiple visible silhouettes or silent runner while gunfire comes elsewhere)
    const visibleEnemyClones = (apocalypseState.clones || []).filter(cl =>
        cl && !cl.isDead && !cl.fadingOut && cl.team !== bot.team &&
        Math.hypot(cl.x - bot.x, cl.y - bot.y) <= 500 &&
        getMapLineOfSight(bot.x, bot.y, cl.x, cl.y)
    );
    if (visibleEnemyClones.length >= 2 ||
        (visibleEnemyClones.length === 1 && (now - (visibleEnemyClones[0].spawnTime || now)) >= 0.35)) {
        const cl = visibleEnemyClones[0];
        return { enemyAbility: APOCALYPSE_ABILITIES.SHADOW_CLONE, threatX: cl.x, threatY: cl.y, target: cl };
    }

    // 4. Global broadcast alert when opposing team triggers Sixth Sense
    if ((apocalypseState.sixthSenseUntilByTeam?.[enemyTeam] || 0) > now) {
        const refThreat = bot.lastHeardSound || bot.targetEnemy || enemies[0] || { x: bot.x + 120, y: bot.y };
        return { enemyAbility: APOCALYPSE_ABILITIES.SIXTH_SENSE, threatX: refThreat.x, threatY: refThreat.y, target: null };
    }

    return null;
}

function stepBotCounterMove(bot, angle, speed, dt) {
    const dx = Math.cos(angle) * speed * dt;
    const dy = Math.sin(angle) * speed * dt;
    const nx = bot.x + dx;
    const ny = bot.y + dy;
    const hitsFire = world.firePatches.some(f => f.life > 0.35 && isPointInFire(nx, ny, f, bot.radius + 6));
    if (hitsFire) return;
    if (!checkWallCollision(nx, bot.y, bot.radius)) bot.x = nx;
    if (!checkWallCollision(bot.x, ny, bot.radius)) bot.y = ny;
}

function evaluateBotApocalypseCounterplay(bot, dt, now) {
    if (world.gameMode === "PRACTICE" || !bot || !bot.isBot || bot.isDead || matchState.roundPhase !== "COMBAT") return;

    // 1. Detect new observable enemy ability cues (~8Hz) when no counter response is active
    if (!bot._apocCounterState || now >= bot._apocCounterState.expiresAt) {
        bot._apocCounterState = null;
        bot._apocCounterThrottle = (bot._apocCounterThrottle || 0) - dt;
        if (bot._apocCounterThrottle > 0) return;
        bot._apocCounterThrottle = 0.12;

        const cue = detectObservableEnemyAbilityThreat(bot, now);
        if (!cue) return;

        const gene = selectBotApocalypseCounterGene(bot, cue.enemyAbility);
        if (!gene) return;

        const coverPt = ['TUCK_HARD_COVER', 'ANCHOR_THICK_WALL', 'EVACUATE_SMOKE_COVER', 'SMOKE_BREAK_LOCK'].includes(gene.tactic)
            ? findNearestCoverPoint(bot, cue.threatX, cue.threatY, gene.coverSearchDist || 140, gene.tactic === 'ANCHOR_THICK_WALL')
            : null;

        bot._apocCounterState = {
            enemyAbility: cue.enemyAbility,
            tactic: gene.tactic,
            gene,
            threatX: cue.threatX,
            threatY: cue.threatY,
            coverPt,
            startedAt: now,
            expiresAt: now + (gene.holdSec ?? 1.8)
        };
        onEvoApocalypseCounterStart(bot, cue.enemyAbility, gene, { x: cue.threatX, y: cue.threatY });
    }

    // 2. Execute lightweight, wall-safe tactical counterplay adjustment
    const st = bot._apocCounterState;
    if (!st || now >= st.expiresAt) return;

    const tactic = st.tactic;
    const awayAng = Math.atan2(bot.y - st.threatY, bot.x - st.threatX);
    const towardAng = normalizeAngle(awayAng + Math.PI);
    const retreatBias = st.gene?.retreatBias ?? 0.65;

    if (tactic === 'EVACUATE_SMOKE_COVER' && isInsideSmoke(bot.x, bot.y, 12)) {
        stepBotCounterMove(bot, awayAng, 95, dt);
        return;
    }

    if (tactic === 'SMOKE_BREAK_LOCK') {
        const nearSmoke = (world.smokeClouds || []).find(c => c && c.life > 1.2 && Math.hypot(c.x - bot.x, c.y - bot.y) <= c.radius + 135);
        if (nearSmoke && !isInsideSmoke(bot.x, bot.y, 6)) {
            stepBotCounterMove(bot, Math.atan2(nearSmoke.y - bot.y, nearSmoke.x - bot.x), 85, dt);
            return;
        }
    }

    if (st.coverPt && ['TUCK_HARD_COVER', 'ANCHOR_THICK_WALL', 'EVACUATE_SMOKE_COVER', 'SMOKE_BREAK_LOCK'].includes(tactic)) {
        const dCover = Math.hypot(st.coverPt.x - bot.x, st.coverPt.y - bot.y);
        if (dCover > 16) {
            stepBotCounterMove(bot, Math.atan2(st.coverPt.y - bot.y, st.coverPt.x - bot.x), 85 * retreatBias, dt);
        } else if (tactic === 'ANCHOR_THICK_WALL') {
            bot.isSilentWalking = true;
        }
        return;
    }

    if (tactic === 'DISPERSE_WIDE' || tactic === 'KITE_SPACING' || tactic === 'BACK_OFF_DENY_BAIT') {
        const latSign = ((bot.id || 0) % 2 === 0) ? 0.35 : -0.35;
        stepBotCounterMove(bot, normalizeAngle(awayAng + latSign), 80 * retreatBias, dt);
        bot.combatCadenceState = "STRAFE";
        return;
    }

    if (tactic === 'COUNTER_SWING_PRESSURE' || tactic === 'PUNISH_THROW_WINDOW') {
        const swingSign = ((bot.id || 0) % 2 === 0) ? 0.45 : -0.45;
        stepBotCounterMove(bot, normalizeAngle(towardAng + swingSign), 60, dt);
        return;
    }

    if (tactic === 'COMMIT_HEADSHOT_BURST' || tactic === 'HOLD_CROSSFIRE_ANGLE') {
        bot.combatCadenceState = "STOP";
        return;
    }

    // Fair behavioral deduction against clones: if current target has been moving without shooting
    // while gunfire comes from a different angle, switch focus to the actual shooter
    if (tactic === 'DISCIPLINE_WAIT_SHOT' && bot.targetEnemy && !bot.targetEnemy.isDead) {
        const t = bot.targetEnemy;
        const targetSilent = (now - (t.lastShotTime || -99)) > 1.25 && Boolean(t.isMoving);
        const recentShot = bot.lastHeardSound &&
            bot.lastHeardSound.type === 'firing_trace' &&
            (now - bot.lastHeardSound.time) < 0.75 &&
            bot.lastHeardSound.shooter &&
            bot.lastHeardSound.shooter !== t &&
            !bot.lastHeardSound.shooter.isDead;
        if (targetSilent && recentShot) {
            const angToTarget = Math.atan2(t.y - bot.y, t.x - bot.x);
            const angToShooter = Math.atan2(bot.lastHeardSound.y - bot.y, bot.lastHeardSound.x - bot.x);
            if (Math.abs(normalizeAngle(angToShooter - angToTarget)) > 0.45) {
                bot.targetEnemy = null;
                bot.cachedPriorityEnemy = null;
                bot.angle = angToShooter;
            }
        }
    }
}

export function updateApocalypseRuntime(dt) {
    if (!isApocalypseMode()) return;
    const now = world.gameTime;

    // 1. Keep Sixth Sense team intel refreshed every tick while active
    if ((apocalypseState.sixthSenseUntilByTeam.CT || 0) > now) {
        syncSixthSenseIntel("CT");
    }
    if ((apocalypseState.sixthSenseUntilByTeam.T || 0) > now) {
        syncSixthSenseIntel("T");
    }

    // 2. Enforce mid-buff AWP cap, run defensive counterplay & emit Adrenaline speed motes
    const chars = world.allCharacters || [];
    for (let i = 0; i < chars.length; i++) {
        const c = chars[i];
        if (!c || c.isDead) continue;

        enforceHunterAWPCap(c, now);
        if (c.isBot) {
            evaluateBotApocalypseCounterplay(c, dt, now);
        }

        // Credit Adrenaline hazard escape if bot popped it under pressure/fire and survived clear
        if (c.isBot && c._adrenalineCastInHazard && (c.adrenalineUntil || 0) > 0 && (c.adrenalineUntil - now) < 0.45) {
            const stillBurning = world.firePatches.some(f => f.life > 0.35 && isPointInFire(c.x, c.y, f, c.radius + 10));
            if (!stillBurning) {
                recordApocalypseAbilityEvent(c, 'ADRENALINE_ESCAPED', {});
                c._adrenalineCastInHazard = false;
            }
        }

        if ((c.adrenalineUntil || 0) > now && c.isMoving && world.particles.length < 130 && rnd() < 0.45) {
            world.particles.push({
                x: c.x + (rnd() - 0.5) * 14,
                y: c.y + (rnd() - 0.5) * 14,
                vx: -(c.vx || 0) * 0.15,
                vy: -(c.vy || 0) * 0.15,
                color: "rgba(56, 189, 248, 0.72)",
                size: 3.0,
                life: 0.22,
                maxLife: 0.22,
                isDust: true
            });
        }
    }

    // 3. Update autonomous Shadow Clones (movement, smoke-affected vision, gradual fade-out)
    const clones = apocalypseState.clones || [];
    for (let i = clones.length - 1; i >= 0; i--) {
        const cl = clones[i];
        if (!cl) {
            clones.splice(i, 1);
            continue;
        }

        if (cl.blindTimer > 0) cl.blindTimer = Math.max(0, cl.blindTimer - dt);

        if (!cl.fadingOut && now >= cl.expiresAt) {
            cl.fadingOut = true;
            cl.fadeStartTime = now;
        }

        if (cl.fadingOut) {
            const fadeElapsed = now - (cl.fadeStartTime || now);
            cl.fadeAlpha = Math.max(0, 1.0 - fadeElapsed / (cl.fadeDuration || 0.55));
            cl.vx *= 0.85;
            cl.vy *= 0.85;
            if (cl.fadeAlpha <= 0.01) {
                cl.isDead = true;
                clones.splice(i, 1);
            }
            continue;
        }

        cl.turnTimer -= dt;
        const speed = 168;
        const stepX = Math.cos(cl.moveAngle) * speed * dt;
        const stepY = Math.sin(cl.moveAngle) * speed * dt;
        const blockedAhead = checkWallCollision(cl.x + Math.cos(cl.moveAngle) * 26, cl.y + Math.sin(cl.moveAngle) * 26, cl.radius + 2);
        const fireAhead = world.firePatches.some(f => f.life > 0.35 && isPointInFire(cl.x + stepX * 6, cl.y + stepY * 6, f, cl.radius + 10));

        if (blockedAhead || fireAhead || cl.turnTimer <= 0) {
            cl.turnTimer = 0.55 + rnd() * 0.65;
            cl.moveAngle = (blockedAhead || fireAhead)
                ? findOpenCloneAngle(cl)
                : normalizeAngle(cl.moveAngle + (rnd() - 0.5) * 0.9);
        }

        const nx = cl.x + Math.cos(cl.moveAngle) * speed * dt;
        const ny = cl.y + Math.sin(cl.moveAngle) * speed * dt;
        let moved = false;
        if (!checkWallCollision(nx, cl.y, cl.radius)) {
            cl.x = nx;
            moved = true;
        }
        if (!checkWallCollision(cl.x, ny, cl.radius)) {
            cl.y = ny;
            moved = true;
        }
        if (!moved) {
            cl.moveAngle = findOpenCloneAngle(cl);
        }
        cl.vx = moved ? Math.cos(cl.moveAngle) * speed : 0;
        cl.vy = moved ? Math.sin(cl.moveAngle) * speed : 0;
        cl.angle = cl.moveAngle;
        cl.isMoving = moved;

        // Share vision with team (obeys walls and smoke occlusion like normal players)
        const spottedNow = scanApocalypseCloneSensors(cl, dt);
        if (spottedNow > 0 && cl.owner?.isBot) {
            recordApocalypseAbilityEvent(cl.owner, 'CLONE_SPOTTED_ENEMY', { count: spottedNow });
        }
    }
}

/* ==========================================================================
   VISUAL RENDERERS (CLONES, AURAS & SIXTH SENSE RED ▲ + YELLOW ! IN SMOKE)
   ========================================================================== */
   export function renderApocalypseClones(ctx, activeFocus, viewerTeam, player, canViewerSeeFn, renderRigFn = null) {
    const clones = apocalypseState.clones || [];
    if (clones.length === 0) return;

    for (let i = 0; i < clones.length; i++) {
        const cl = clones[i];
        if (!cl || cl.isDead || cl.fadeAlpha <= 0.01) continue;

        const isEnemyClone = cl.team !== viewerTeam && !(player && player.isDead);
        const visible = !isEnemyClone ||
            (isPointVisibleToTeam(cl.x, cl.y, viewerTeam) && (!canViewerSeeFn || canViewerSeeFn(activeFocus, cl.x, cl.y, cl)));
        if (!visible) continue;

        const smokeFade = (isEnemyClone && world.smokeVisionFactor > 0.01)
            ? Math.max(0.0, 1.0 - world.smokeVisionFactor)
            : 1.0;
        const alpha = cl.fadeAlpha * smokeFade;
        if (alpha <= 0.01) continue;

        const isCT = cl.team === "CT";
        const isGoldClone = isGoldApexBot(cl.owner);

        // Subtle purple rim visible to caster's team only; enemies see a 100% authentic operative rig
        const drawFriendlyRim = !isEnemyClone
            ? (rCtx, torsoR) => {
                rCtx.strokeStyle = "rgba(192, 132, 252, 0.75)";
                rCtx.lineWidth = 2.0;
                rCtx.setLineDash([4, 3]);
                rCtx.beginPath();
                rCtx.arc(0, 0, torsoR + 4, 0, Math.PI * 2);
                rCtx.stroke();
                rCtx.setLineDash([]);
            }
            : null;

        ctx.save();
        ctx.globalAlpha = alpha;
        if (typeof renderRigFn === "function") {
            renderRigFn(ctx, cl, cl.angle || 0, isGoldClone, cl.x, cl.y, drawFriendlyRim);
        }
        ctx.restore();

        ctx.save();
        ctx.globalAlpha = alpha;
        if (cl.health < 100) {
            ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
            ctx.fillRect(cl.x - 20, cl.y - 28, 40, 5);
            ctx.fillStyle = isGoldClone ? "#facc15" : (isCT ? "#60a5fa" : "#f87171");
            ctx.fillRect(cl.x - 20, cl.y - 28, (cl.health / 100) * 40, 5);
        }
        ctx.font = "bold 10px sans-serif";
        ctx.fillStyle = isGoldClone ? "#fde047" : (isCT ? "#93c5fd" : "#fca5a5");
        ctx.textAlign = "center";
        const enemyTag = cl.owner?.isBot ? `${cl.name} [${cl.archetype}]` : cl.name;
        const tag = !isEnemyClone ? `${cl.name} [分身]` : enemyTag;
        ctx.fillText(tag, cl.x, cl.y - 32);
        ctx.restore();
    }
}
    const clones = apocalypseState.clones || [];
    if (clones.length === 0) return;

    for (let i = 0; i < clones.length; i++) {
        const cl = clones[i];
        if (!cl || cl.isDead || cl.fadeAlpha <= 0.01) continue;

        const isEnemyClone = cl.team !== viewerTeam && !(player && player.isDead);
        const visible = !isEnemyClone ||
            (isPointVisibleToTeam(cl.x, cl.y, viewerTeam) && (!canViewerSeeFn || canViewerSeeFn(activeFocus, cl.x, cl.y, cl)));
        if (!visible) continue;

        const smokeFade = (isEnemyClone && world.smokeVisionFactor > 0.01)
            ? Math.max(0.0, 1.0 - world.smokeVisionFactor)
            : 1.0;
        const alpha = cl.fadeAlpha * smokeFade;
        if (alpha <= 0.01) continue;

        const isCT = cl.team === "CT";
        const isGoldClone = isGoldApexBot(cl.owner);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(cl.x, cl.y);
        ctx.rotate(cl.angle || 0);

        // Match Gold Apex aura on enemy gold bot clones so the decoy stays convincing
        if (isGoldClone) {
            const goldPulse = 0.5 + 0.5 * Math.sin(world.gameTime * 3.8);
            const auraR = (TORSO_RADIUS + 17) * (0.97 + goldPulse * 0.06);
            const auraGrad = ctx.createRadialGradient(0, 0, 10, 0, 0, auraR);
            auraGrad.addColorStop(0.0, "rgba(254, 240, 138, 0.42)");
            auraGrad.addColorStop(0.45, "rgba(234, 179, 8, 0.24)");
            auraGrad.addColorStop(0.78, "rgba(217, 119, 6, 0.08)");
            auraGrad.addColorStop(1.0, "rgba(217, 119, 6, 0.0)");
            ctx.fillStyle = auraGrad;
            ctx.beginPath();
            ctx.arc(0, 0, auraR, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = "rgba(250, 204, 21, 0.58)";
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(0, 0, (TORSO_RADIUS + 4.5) * (0.97 + goldPulse * 0.06), 0, Math.PI * 2);
            ctx.stroke();
        }

        // Subtle purple rim visible to caster's team only; enemies see an authentic decoy
        if (!isEnemyClone) {
            ctx.strokeStyle = "rgba(192, 132, 252, 0.75)";
            ctx.lineWidth = 2.0;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.arc(0, 0, TORSO_RADIUS + 4, 0, Math.PI * 2);
            ctx.stroke();
            ctx.setLineDash([]);
        }

        ctx.fillStyle = isGoldClone ? "#a16207" : (isCT ? "#1e3a8a" : "#7f1d1d");
        ctx.strokeStyle = "#09090b";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, TORSO_RADIUS, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isGoldClone ? "#eab308" : (isCT ? "#2563eb" : "#b91c1c");
        ctx.beginPath();
        if (ctx.roundRect) {
            ctx.roundRect(-8, -10, 16, 20, 4);
        } else {
            ctx.rect(-8, -10, 16, 20);
        }
        ctx.fill();

        ctx.fillStyle = isGoldClone ? (cl.hasHelmet ? "#ca8a04" : "#fef08a") : (cl.hasHelmet ? "#475569" : "#fbcfe8");
        ctx.strokeStyle = "#09090b";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(HEAD_OFFSET, 0, HEAD_RADIUS, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        if (cl.hasHelmet) {
            ctx.fillStyle = "#1e293b";
            ctx.fillRect(HEAD_OFFSET + 2, -3.5, 3, 7);
        }

        ctx.restore();

        ctx.save();
        ctx.globalAlpha = alpha;
        if (cl.health < 100) {
            ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
            ctx.fillRect(cl.x - 20, cl.y - 28, 40, 5);
            ctx.fillStyle = isGoldClone ? "#facc15" : (isCT ? "#60a5fa" : "#f87171");
            ctx.fillRect(cl.x - 20, cl.y - 28, (cl.health / 100) * 40, 5);
        }
        ctx.font = "bold 10px sans-serif";
        ctx.fillStyle = isGoldClone ? "#fde047" : (isCT ? "#93c5fd" : "#fca5a5");
        ctx.textAlign = "center";
        const tag = !isEnemyClone ? `${cl.name} [分身]` : `${cl.name} [${cl.archetype}]`;
        ctx.fillText(tag, cl.x, cl.y - 32);
        ctx.restore();
    }
}

export function renderApocalypseEntityEffects(ctx, char) {
    if (!isApocalypseMode() || !char || char.isDead) return;
    const now = world.gameTime;
    const pulse = 0.5 + 0.5 * Math.sin(now * 10);

    let barRatio = 0;
    let barColor = null;

    // 腎上腺素: cyan electric aura
    if ((char.adrenalineUntil || 0) > now) {
        const rem = char.adrenalineUntil - now;
        const maxDur = APOCALYPSE_ABILITY_META.ADRENALINE.duration ?? 2.0;
        barRatio = Math.min(1, rem / maxDur);
        barColor = "#38bdf8";

        ctx.save();
        ctx.strokeStyle = `rgba(56, 189, 248, ${(0.55 + 0.4 * pulse).toFixed(2)})`;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.arc(char.x, char.y, TORSO_RADIUS + 6 + pulse * 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    }

    // 獵人本能: crimson-orange tracking ring
    if ((char.hunterInstinctUntil || 0) > now) {
        const rem = char.hunterInstinctUntil - now;
        const isAWP = char.getEquippedKey?.() === "AWP";
        const maxDur = isAWP
            ? (APOCALYPSE_ABILITY_META.HUNTER_INSTINCT.awpDuration ?? 0.5)
            : (APOCALYPSE_ABILITY_META.HUNTER_INSTINCT.duration ?? 1.0);
        barRatio = Math.min(1, rem / Math.max(0.1, maxDur));
        barColor = "#f97316";

        ctx.save();
        ctx.strokeStyle = `rgba(249, 115, 22, ${(0.65 + 0.35 * pulse).toFixed(2)})`;
        ctx.lineWidth = 2.4;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.arc(char.x, char.y, TORSO_RADIUS + 8, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
    }

    // 花樣年華: golden charged ring
    if (char.primeUtilityCharged) {
        ctx.save();
        ctx.strokeStyle = `rgba(250, 204, 21, ${(0.60 + 0.35 * pulse).toFixed(2)})`;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(char.x, char.y, TORSO_RADIUS + 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    }

    // Compact duration bar below active buff caster
    if (barColor && barRatio > 0.01) {
        const bw = 34;
        const bx = char.x - bw * 0.5;
        const by = char.y + TORSO_RADIUS + 6;
        ctx.save();
        ctx.fillStyle = "rgba(0, 0, 0, 0.72)";
        ctx.fillRect(bx - 1, by - 1, bw + 2, 5);
        ctx.fillStyle = barColor;
        ctx.fillRect(bx, by, bw * barRatio, 3);
        ctx.restore();
    }

    // Floating cast badge popup above caster (synced 1:1 with live ability active state)
    const pop = char.apocalypseActivePopup;
    if (pop) {
        const el = now - pop.startTime;
        let isActive = false;
        let remaining = 0;

        if (pop.abilityKey === APOCALYPSE_ABILITIES.HUNTER_INSTINCT) {
            remaining = (char.hunterInstinctUntil || 0) - now;
            isActive = remaining > 0;
        } else if (pop.abilityKey === APOCALYPSE_ABILITIES.ADRENALINE) {
            remaining = (char.adrenalineUntil || 0) - now;
            isActive = remaining > 0;
        } else if (pop.abilityKey === APOCALYPSE_ABILITIES.SIXTH_SENSE) {
            remaining = (char.sixthSenseCastUntil || 0) - now;
            isActive = remaining > 0;
        } else if (pop.abilityKey === APOCALYPSE_ABILITIES.PRIME_UTILITY) {
            isActive = Boolean(char.primeUtilityCharged);
            remaining = Infinity;
        } else if (pop.abilityKey === APOCALYPSE_ABILITIES.SHADOW_CLONE) {
            const clones = apocalypseState.clones || [];
            let maxCloneEnd = 0;
            for (let i = 0; i < clones.length; i++) {
                const cl = clones[i];
                if (cl && cl.owner === char && !cl.isDead && !cl.fadingOut && (cl.expiresAt || 0) > maxCloneEnd) {
                    maxCloneEnd = cl.expiresAt;
                }
            }
            remaining = maxCloneEnd - now;
            isActive = remaining > 0;
        } else {
            const fallbackDur = pop.duration || 2.0;
            remaining = fallbackDur - el;
            isActive = el >= 0 && remaining > 0;
        }

        if (el >= 0 && isActive) {
            const fadeWin = pop.abilityKey === APOCALYPSE_ABILITIES.HUNTER_INSTINCT ? 0.16 : 0.35;
            const alpha = (Number.isFinite(remaining) && remaining < fadeWin)
                ? Math.max(0, remaining / fadeWin)
                : 1.0;
            const yOff = 48 + Math.min(14, el * 26);
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.font = "900 11px 'Inter', sans-serif";
            ctx.textAlign = "center";
            const label = `⚡ ${pop.name}`;
            const w = Math.max(66, ctx.measureText(label).width + 16);
            ctx.fillStyle = "rgba(9, 9, 11, 0.88)";
            ctx.strokeStyle = pop.color || "#facc15";
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(char.x - w / 2, char.y - yOff - 10, w, 20, 6);
            else ctx.rect(char.x - w / 2, char.y - yOff - 10, w, 20);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = pop.color || "#facc15";
            ctx.fillText(label, char.x, char.y - yOff + 4);
            ctx.restore();
        } else {
            char.apocalypseActivePopup = null;
        }
    }
}

export function renderSixthSenseOverlay(ctx, viewerTeam, player, screenWidth, screenHeight) {
    if (!isApocalypseMode()) return;
    const now = world.gameTime;
    const teamUntil = apocalypseState.sixthSenseUntilByTeam?.[viewerTeam] || 0;
    const otherTeam = viewerTeam === "CT" ? "T" : "CT";
    const enemyUntil = apocalypseState.sixthSenseUntilByTeam?.[otherTeam] || 0;
    const isSpectator = Boolean(player && player.isDead);
    const zoom = (Number.isFinite(world.cameraZoom) && world.cameraZoom > 0.01) ? world.cameraZoom : 1.0;
    const FADE_OUT_SEC = 0.85;

    // 1. Casting Team View: reveal opponents with sonar ring + red ▲ / yellow !
    const activeTeam = teamUntil > now
        ? viewerTeam
        : (isSpectator && enemyUntil > now ? otherTeam : null);

    if (activeTeam) {
        const activeUntil = apocalypseState.sixthSenseUntilByTeam?.[activeTeam] || 0;
        const remaining = activeUntil - now;
        if (remaining > 0) {
            const rawFade = remaining < FADE_OUT_SEC ? Math.max(0, remaining / FADE_OUT_SEC) : 1.0;
            const fadeAlpha = rawFade * rawFade * (3 - 2 * rawFade);
            const enemies = activeTeam === "CT" ? (world.livingT || []) : (world.livingCT || []);

            if (fadeAlpha > 0.01 && enemies.length > 0) {
                const fadeScale = 0.82 + 0.18 * fadeAlpha;
                const fadeLift = -6 * (1 - fadeAlpha);
                const pulse = (0.5 + 0.5 * Math.sin(now * 12)) * fadeAlpha;

                ctx.save();
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                ctx.globalAlpha = fadeAlpha;

                for (let i = 0; i < enemies.length; i++) {
                    const enemy = enemies[i];
                    if (!enemy || enemy.isDead) continue;

                    const sx = (enemy.x - world.cameraX - screenWidth / 2) * zoom + screenWidth / 2;
                    const sy = (enemy.y - world.cameraY - screenHeight / 2) * zoom + screenHeight / 2;
                    if (sx < -60 || sx > screenWidth + 60 || sy < -60 || sy > screenHeight + 60) continue;

                    const inSmoke = isInsideSmoke(enemy.x, enemy.y, 12);
                    const triSize = ((inSmoke ? 17 : 13) + pulse * 2.5) * fadeScale;

                    ctx.save();
                    ctx.translate(sx, sy);

                    // Pulsing crimson sonar ring around revealed opponent
                    ctx.strokeStyle = `rgba(239, 68, 68, ${(0.45 + 0.45 * pulse).toFixed(2)})`;
                    ctx.lineWidth = inSmoke ? 2.4 : 1.8;
                    ctx.beginPath();
                    ctx.arc(0, 0, (TORSO_RADIUS + 7) * zoom + pulse * 4, 0, Math.PI * 2);
                    ctx.stroke();

                    // Red warning triangle (▲) with yellow exclamation mark (!)
                    const triCenterY = (inSmoke ? -6 : -24 * zoom) + fadeLift;
                    ctx.translate(0, triCenterY);

                    ctx.beginPath();
                    ctx.moveTo(0, -triSize);
                    ctx.lineTo(triSize * 0.92, triSize * 0.72);
                    ctx.lineTo(-triSize * 0.92, triSize * 0.72);
                    ctx.closePath();

                    ctx.fillStyle = inSmoke ? "rgba(220, 38, 38, 0.94)" : "rgba(220, 38, 38, 0.80)";
                    ctx.fill();
                    ctx.strokeStyle = inSmoke ? "#facc15" : "#fecaca";
                    ctx.lineWidth = inSmoke ? 2.2 : 1.6;
                    ctx.stroke();

                    ctx.fillStyle = "#fde047";
                    ctx.font = inSmoke ? "900 17px 'Inter', sans-serif" : "900 12px 'Inter', sans-serif";
                    ctx.textAlign = "center";
                    ctx.textBaseline = "middle";
                    ctx.fillText("!", 0, 1);

                    if (inSmoke) {
                        ctx.font = "900 9px 'Share Tech Mono', monospace";
                        ctx.fillStyle = "#fef08a";
                        ctx.strokeStyle = "rgba(0, 0, 0, 0.9)";
                        ctx.lineWidth = 2.5;
                        ctx.strokeText("SMOKE", 0, triSize + 9);
                        ctx.fillText("SMOKE", 0, triSize + 9);
                    }

                    ctx.restore();
                }

                ctx.restore();
            }
        }
    }

    // 2. Exposed Target View: draw pulsing crimson sonar circle at feet of viewer's team while revealed by enemy Sixth Sense
    if (!isSpectator && enemyUntil > now) {
        const expRem = enemyUntil - now;
        const rawExpFade = expRem < FADE_OUT_SEC ? Math.max(0, expRem / FADE_OUT_SEC) : 1.0;
        const expFadeAlpha = rawExpFade * rawExpFade * (3 - 2 * rawExpFade);
        const exposedAllies = viewerTeam === "CT" ? (world.livingCT || []) : (world.livingT || []);

        if (expFadeAlpha > 0.01 && exposedAllies.length > 0) {
            const expPulse = (0.5 + 0.5 * Math.sin(now * 12)) * expFadeAlpha;

            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalAlpha = expFadeAlpha;

            for (let i = 0; i < exposedAllies.length; i++) {
                const ally = exposedAllies[i];
                if (!ally || ally.isDead) continue;

                const sx = (ally.x - world.cameraX - screenWidth / 2) * zoom + screenWidth / 2;
                const sy = (ally.y - world.cameraY - screenHeight / 2) * zoom + screenHeight / 2;
                if (sx < -60 || sx > screenWidth + 60 || sy < -60 || sy > screenHeight + 60) continue;

                const ringR = (TORSO_RADIUS + 7) * zoom + expPulse * 4;
                ctx.strokeStyle = `rgba(239, 68, 68, ${(0.55 + 0.40 * expPulse).toFixed(2)})`;
                ctx.lineWidth = 2.2;
                ctx.beginPath();
                ctx.arc(sx, sy, ringR, 0, Math.PI * 2);
                ctx.stroke();

                ctx.strokeStyle = `rgba(250, 204, 21, ${(0.28 + 0.28 * expPulse).toFixed(2)})`;
                ctx.lineWidth = 1.2;
                ctx.setLineDash([5, 4]);
                ctx.beginPath();
                ctx.arc(sx, sy, ringR + 4.5, 0, Math.PI * 2);
                ctx.stroke();
                ctx.setLineDash([]);
            }

            ctx.restore();
        }
    }
}
