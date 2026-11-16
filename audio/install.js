/**
 * DMAX 挂机英雄 · 音频系统无侵入兼容桥
 *
 * 作用：不改 game.js 一个字节，把现有 20+ 个 sfx*() 调用点接到事件驱动的 AudioEngine。
 *   · 保留所有既有方法名与调用语义，玩法代码零改动
 *   · 保留旧设置面板（musicMuted / sfxMuted / persistSettings）与旧存档键
 *   · 支持 DMAXAudioUninstall(Game) 完整还原，验收失败可一键回退
 *
 * 加载顺序要求：必须在 game.js 中所有 `Game.prototype.xxx = ...` 执行完之后调用。
 *   · 微信小游戏：buildEgretWxgame.js 生成的入口里，`${mainBundle}` 之后调用
 *   · H5：egret-game.html 里 game.js 的 <script> 之后调用
 *
 * 用法：
 *   var A = require('./audio/AudioEngine.js');
 *   var install = require('./audio/install.js');
 *   install(Game, { assetRoot: 'assets/audio' });
 */
/**
 * R119 订正（2026-11-14 12:00 · 号主「根据每个功能\技能释放和打击感的特点
 * 进行重做」「每个职业的不同」「每个换场的背景音乐」）：
 * 下方 R118 及更早逻辑按红线 6 逐字保留为历史快照；本块是唯一有效检查点。
 *
 * ① 技能音：原 sfxSkillCast 只把 7 个位骨架配一个 JOB_PITCH 音高系数，
 *    六个职业在主路径听上去是同一个 triangle 620Hz（H5 兜底反而有完整
 *    「位 × 职业」矩阵）。改为从 CFG.skillMatrix 取 42 格事件，位定骨架、
 *    职业定材质，双端（webaudio 合成 / sample 降级）同源。JOB_PITCH 逐字
 *    留档但不再参与技能音，避免矩阵音高被二次缩放。
 * ② 打击感：CFG.hitHeavy 把重击分到六职业各自的 .heavy 事件（三段式
 *    瞬态/体感/尾韵 + 一记 sub），不再只是把同一条音放大 1.12 倍。
 * ③ 换场：resolveTrack 增加 chapter / victory / rebirth / hidden 语义别名，
 *    指向既有六首曲（不新增曲 key、不动 R118 三态映射与 220ms 换曲链路）；
 *    打完 BOSS 的新画面额外发一次 scene.chapter_up 音乐性过门。
 * ④ 职业主题 theme.<job> 由游戏侧 postSceneAudio('theme:<jobId>') 在转职
 *    成功时触发；事件 id 一律从 CFG.jobThemes / sceneStingers 派生，禁止手抄。
 */
(function (global) {
  'use strict';

  function resolveAudio() {
    if (global.DMAXAudio) return global.DMAXAudio;
    if (typeof require === 'function') {
      var paths = ['./AudioEngine.js', '../runtime/AudioEngine.js', './audio/AudioEngine.js'];
      for (var i = 0; i < paths.length; i++) {
        try { return require(paths[i]); } catch (e) {}
      }
    }
    return null;
  }

  var A = resolveAudio();

  var JOB_PITCH = {
    trainee_mage: 1.00, blade_mage: 1.14, star_oracle: 1.28,
    spirit_guard: 0.90, shadow_rogue: 1.34, crystal_knight: 0.74
  };

  function cfg() {
    if (global.DMAX_AUDIO_CONFIG) return global.DMAX_AUDIO_CONFIG;
    if (typeof require === 'function') {
      try { return require('./audio-config.js'); } catch (e) {}
      try { return require('../runtime/audio-config.js'); } catch (e2) {}
    }
    return { jobMap: {}, skillSlots: ['volley', 'pierce', 'sweep', 'sigil', 'dome', 'bloom', 'cataclysm'] };
  }

  function install(Game, options) {
    if (!A) throw new Error('[audio] 未找到 AudioEngine.js');
    if (typeof Game !== 'function' || !Game.prototype) {
      throw new Error('[audio] Game 未定义：请在 game.js 主包执行完之后再调用 install(Game)');
    }
    var P = Game.prototype;
    if (P.__dmaxAudioSaved) return A;  // 幂等

    var CFG = cfg();
    var saved = {};
    function wrap(name, fn) {
      saved[name] = P[name];
      P[name] = fn;
    }
    function original(name, self, args) {
      var f = saved[name];
      if (typeof f === 'function') return f.apply(self, args || []);
    }

    A.init(options || {});

    // ---- 设置：沿用旧键，设置面板两个开关零改动继续生效 ----
    wrap('initSound', function () {
      var s = A.getSettings();
      this.musicMuted = !!s.musicMuted;
      this.sfxMuted = !!s.sfxMuted;
      this.soundMuted = this.musicMuted && this.sfxMuted;
      this._audioCtx = A.getContext();
      // R121：以游戏存档的音量档为真值，初始化即同步（老档缺字段按 1，行为不变）。
      try { A.setBusVolume('music', CFG.buses.music * (isFinite(this.musicVol) ? this.musicVol : 1)); } catch (eMv0) {}
      try { A.setBusVolume('sfx', CFG.buses.sfx * (isFinite(this.sfxVol) ? this.sfxVol : 1)); } catch (eSv0) {}
      // 原 initSound 会用 localStorage 再覆盖一遍并挂 DOM 解锁监听；
      // 引擎的 bindLifecycle 已统一处理 wx / H5 两条链路，这里不再重复注册。
      return this._audioCtx;
    });

    wrap('persistSettings', function () {
      A.setMuted('music', !!this.musicMuted);
      A.setMuted('sfx', !!this.sfxMuted);
      this.soundMuted = this.musicMuted && this.sfxMuted;
      // R121：用户音量档同步到资产路径（基准×档位；作曲总线基准不动，档位乘在其上）。
      try { A.setBusVolume('music', CFG.buses.music * (isFinite(this.musicVol) ? this.musicVol : 1)); } catch (eMv) {}
      try { A.setBusVolume('sfx', CFG.buses.sfx * (isFinite(this.sfxVol) ? this.sfxVol : 1)); } catch (eSv) {}
      return original('persistSettings', this, arguments);
    });

    // R121：音量档变化时的独立入口（设置面板档位条直接调它，不必等持久化）。
    if (typeof P.applyAudioVolume === 'function') {
      wrap('applyAudioVolume', function () {
        var mv = isFinite(this.musicVol) ? Math.max(0, Math.min(1, this.musicVol)) : 1;
        var sv = isFinite(this.sfxVol) ? Math.max(0, Math.min(1, this.sfxVol)) : 1;
        try { A.setBusVolume('music', CFG.buses.music * mv); } catch (eMv2) {}
        try { A.setBusVolume('sfx', CFG.buses.sfx * sv); } catch (eSv2) {}
        return original('applyAudioVolume', this, arguments);
      });
    }

    // ---- 底层原语：兼容 sfxCombo / game.js:8963 等内联 _beep 调用 ----
    wrap('ensureAudio', function () { return A.getContext(); });
    wrap('_beep', function (opts) { return A.rawTone(opts || {}); });
    wrap('_sndNoise', function (opts) { return A.rawNoise(opts || {}); });
    // R115：通用事件入口，玩法侧只传 eventId，不再依赖具体 sfx* 方法名
    wrap('postAudio', function (eventId, params) { return A.post(eventId, params || {}); });

    // ---- 事件映射：玩法调用点完全不用改 ----
    function hitEvent(self, kind) {
      // R119：统一返回对象（旧实现 crit / boss 分支返回字符串，sfxHit 里读 .id
      // 会拿到 undefined，属潜在静默失效，顺手订正，不改变既有调用语义）。
      if (kind === 'crit') return { id: 'combat.crit', gain: 1 };
      if (kind === 'boss') return { id: 'boss.hit', gain: 1 };
      var id = (CFG.jobMap && CFG.jobMap[self.jobId]) || 'mage';
      // 重击走该职业专属的 heavy 配方，而不是把轻击音放大。
      if (kind === 'heavy' && CFG.hitHeavy && CFG.hitHeavy[id]) {
        return { id: CFG.hitHeavy[id], gain: 1 };
      }
      return { id: 'combat.hit.' + id, gain: 1 };
    }

    wrap('sfxClick', function () { return A.post('ui.click'); });
    wrap('sfxHit', function (kind) {
      var h = hitEvent(this, kind);
      return A.post(h.id, { gain: h.gain });
    });
    wrap('sfxAttack', function (heavy) { return this.sfxHit(heavy ? 'heavy' : 'light'); });
    wrap('sfxCrit', function () { return A.post('combat.crit'); });
    wrap('sfxKill', function () { return A.post('combat.kill'); });
    wrap('sfxHurt', function () { return A.post('combat.hurt'); });
    wrap('sfxSupport', function () { return A.post('combat.support'); });
    wrap('sfxHitBoss', function () { return A.post('boss.hit'); });
    wrap('sfxLevelUp', function () { return A.post('player.levelup'); });
    wrap('sfxUnlock', function () { return A.post('player.unlock'); });
    wrap('sfxBossEnter', function () { return A.post('boss.enter'); });
    wrap('sfxVictory', function () { return A.post('meta.victory'); });
    // R123：真阵亡 = 停掉循环 BGM + 播**一次性**「死亡结算乐句」，播完静音。
    // 旧版只 A.post('meta.defeat')（下行三音 stinger），而循环 BGM 仍会切到
    // defeat 曲一直放；号主要的是「一段、不循环、死完之后静音，复活/下一步
    // 再重新开始」。stopMusic() 会清掉 setBgmScene('quiet') 刚排的 220ms
    // 换曲定时器，所以那次换曲不会真的落地。事件 id 从 CFG.sceneStingers.death
    // 派生，禁止手抄；走 music 总线 → 受 R121 的音乐音量档位控制。
    wrap('sfxDefeat', function () {
      A.stopMusic();
      var st = CFG.sceneStingers;
      return A.post((st && st.death) || 'scene.death');
    });
    wrap('sfxCombo', function () { return A.post('combat.combo'); });

    // R119 技能音 = 位（节奏骨架）× 职业（材质）的 42 格真实事件。
    // 旧版只传 pitch，主路径七个位全是同一个 triangle 620Hz；现在每个格子
    // 有自己的波形 / 基频 / 噪声带 / 泛音 / 尾韵 / 空间，sample 降级后端
    // 也读同一个事件 id 对应的 mp3，双端一耳朵一致。
    // JOB_PITCH 按红线 6 逐字留档在文件头部，不再参与（矩阵已含职业音高）。
    wrap('sfxSkillCast', function (idx) {
      var slots = CFG.skillSlots || ['volley'];
      var slot = slots[(idx | 0) % slots.length];
      var job = (CFG.jobMap && CFG.jobMap[this.jobId]) || 'mage';
      var row = CFG.skillMatrix && CFG.skillMatrix[slot];
      var eid = (row && row[job]) || ('skill.' + slot);
      return A.post(eid);
    });
    wrap('sfxSkill', function (idx) { return this.sfxSkillCast(idx); });

    // ---- R117 画面 → 曲目映射（三段画面 + 章节轮换）----
    // 号主要求：「平常挂机一个音乐，BOSS 来了固定一个音乐，BOSS 打完之后
    // 变成了新的画面，这时候再来一种音乐」「做个两到三个，然后进行切换」。
    // 游戏每 10 波一个 BOSS；打完 nextWave() 里 wave++ 后章节号 +1，
    // 于是「通关后的新画面」自动落到挂机曲池的下一首 —— 一次切换，
    // 换曲早于 1400ms 的刷波延时，玩家听到的是「打完了，曲子变了」。
    var FIELD_TRACKS = ['field_1', 'field_2', 'field_3'];
    var BOSS_TRACKS = ['boss_1', 'boss_2'];
    // R119 换场语义别名：只做「新画面 → 既有曲」的映射，不新增曲 key、
    // 不改 battle/boss/quiet/clear 四条的解析结果（check:music 5 点断言不破）。
    //   chapter / victory = 打完 BOSS 的新画面（与 clear 同曲）
    //   rebirth           = 转生后回到第 1 章
    //   hidden            = 隐藏怪出现，画面不换曲，只由游戏侧发 stinger
    var SCENE_ALIAS = {
      battle: 'battle', boss: 'boss', quiet: 'quiet', clear: 'clear',
      chapter: 'clear', victory: 'clear', rebirth: 'rebirth', hidden: 'battle'
    };
    function resolveTrack(scene, wave) {
      var s = SCENE_ALIAS[scene] || scene;
      var w = Math.max(1, Number(wave) || 1);
      var chapter = Math.floor((w - 1) / 10);      // 1~10 波 → 0，11~20 波 → 1
      if (s === 'boss') {
        var bi = Math.floor(w / 10) - 1;           // 第 10 波 → 0，第 20 波 → 1
        return BOSS_TRACKS[((bi % 2) + 2) % 2];
      }
      if (s === 'quiet') return 'defeat';
      if (s === 'rebirth') return FIELD_TRACKS[0];
      // battle（普通波）与 clear（通关后新画面）都指向当前章节的挂机曲
      return FIELD_TRACKS[((chapter % 3) + 3) % 3];
    }

    // ---- 音乐：换成前瞻调度器 + 快速淡入淡出 ----
    wrap('startBgm', function () {
      this._bgmTimer = null;  // 让旧代码里的 clearInterval 变成无害 no-op
      // 读档续玩时按当前波次落到对应章节曲，不要永远从 field_1 起
      var track = resolveTrack('battle', this.wave);
      this._bgmScene = track;
      // R123：复活 / 关面板重新起音乐时，把强度恢复到当前章节的正常值。
      // 死亡前若是 BOSS 波 intensity 会在 0.72+，旧 setBgmScene('quiet') 又会
      // 压到 0.20；不重置的话复活后会带着错误强度回到普通波（偏满或偏轻）。
      // 公式与 setBgmScene wrap 的 battle 分支同源，按复活后的 wave 计算。
      var w0 = Math.max(1, Number(this.wave) || 1);
      A.setMusicIntensity(Math.max(0, Math.min(1,
        0.42 + Math.min(0.30, Math.floor((w0 - 1) / 50) * 0.06)
        + (((w0 - 1) % 10) / 10) * 0.12)));
      A.setMusicScene(track, true);
      return A.startMusic();
    });
    wrap('stopBgm', function () {
      this._bgmTimer = null;
      return A.stopMusic();
    });
    wrap('setBgmScene', function (scene) {
      var track = resolveTrack(scene, this.wave);
      this._bgmScene = track;
      // 强度分层：越深章节越满，BOSS 再加一档，战败收回最低。
      // intensity 只作用于旋律 / 脉搏 / 拨弦三层，和弦 stab 与低音恒定。
      var w = Math.max(1, Number(this.wave) || 1);
      var chapter = Math.floor((w - 1) / 50);
      var inChapter = ((w - 1) % 10) / 10;
      var v = (scene === 'quiet') ? 0.20
        : 0.42 + Math.min(0.30, chapter * 0.06) + inChapter * 0.12
          + (scene === 'boss' ? 0.30 : 0);
      A.setMusicIntensity(Math.max(0, Math.min(1, v)));
      // R119：打完 BOSS 的新画面除了换曲，再给一记音乐性过门（上行四音 +
      // 亮尾 + sub）。只在 clear/chapter/victory 三个低频语义发，普通波
      // setBgmScene('battle') 每次刷波都调，绝不能挂 stinger 变成噪声墙。
      if ((scene === 'clear' || scene === 'chapter' || scene === 'victory') &&
          CFG.sceneStingers && CFG.sceneStingers.chapterUp) {
        A.post(CFG.sceneStingers.chapterUp);
      }
      return A.setMusicScene(track);
    });

    // 保留 haptic 原语义（战败 / BOSS 登场等才震），不额外接管
    P.__dmaxAudioSaved = saved;
    if (typeof console !== 'undefined' && console.log) {
      console.log('[audio] installed, mode=' + A.getStats().mode);
    }
    return A;
  }

  function uninstall(Game) {
    if (!Game || !Game.prototype || !Game.prototype.__dmaxAudioSaved) return false;
    var P = Game.prototype;
    var saved = P.__dmaxAudioSaved;
    Object.keys(saved).forEach(function (k) {
      if (saved[k] === undefined) delete P[k];
      else P[k] = saved[k];
    });
    delete P.__dmaxAudioSaved;
    if (A) A.destroy();
    return true;
  }

  global.DMAXAudioInstall = install;
  global.DMAXAudioUninstall = uninstall;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { install: install, uninstall: uninstall };
  }
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof window !== 'undefined' ? window
    : (typeof global !== 'undefined' ? global : this)));
