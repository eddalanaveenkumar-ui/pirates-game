import * as THREE from 'three/webgpu';
import { createPirateCharacter } from './pirate-character.js';

const PI = Math.PI;
const clamp = THREE.MathUtils.clamp;

/**
 * Game integration for the full-quality supplied pirate character.
 *
 * All geometry, textures, cloth/hair systems and baked clips are created in the
 * constructor. Nothing is fetched or built while the player is moving.
 */
export class PiratePlayer {
  constructor(scene, rig) {
    this.rig = rig;
    this.settings = { avatar: true, animation: 'Auto' };
    this.animationNames = ['Auto'];
    this.group = new THREE.Group();
    this.group.name = 'Pirate player';
    scene.add(this.group);

    const character = createPirateCharacter();
    Object.assign(this, character);
    this.group.add(this.char);

    // The supplied character uses dark, physically based cloth and skin.
    // Local key/rim lights keep that detail readable without brightening the
    // entire island or replacing any of the reference materials.
    this.avatarKey = new THREE.PointLight(0xffe0bd, 18, 7, 2);
    this.avatarKey.position.set(1.5, 2.8, 2);
    this.avatarRim = new THREE.PointLight(0x99bbff, 10, 6, 2);
    this.avatarRim.position.set(-2, 2.2, -2);
    this.group.add(this.avatarKey, this.avatarRim);

    // Bake every clip up front, including the non-looping death clip.
    this.mixer = new THREE.AnimationMixer(this.char);
    this.actions = {};
    this.clipSpeeds = {};
    for (const [name, definition] of Object.entries(this.CLIPS)) {
      const action = this.mixer.clipAction(this.bake(name, definition));
      if (!definition[1]) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      this.actions[name] = action;
      this.clipSpeeds[name] = Math.abs(definition[3] || 0);
      this.animationNames.push(name);
    }

    this.current = null;
    this.simAccumulator = 0;
    this.play('Idle');
    this.group.visible = false;
  }

  play(name) {
    const next = this.actions[name];
    if (!next) return;
    if (next !== this.current) {
      next.reset().play();
      if (this.current) this.current.crossFadeTo(next, .28, false);
      this.current = next;
    } else if (!next.isRunning() || next.paused) {
      // Allows a finished one-shot clip, such as Death, to be replayed.
      next.reset().play();
    }
  }

  automaticClip() {
    const rig = this.rig;
    if (!rig.moving || rig.moveSpeed <= .05) return 'Idle';
    const forward = rig.keys.has('KeyW') || rig.keys.has('ArrowUp');
    const backward = rig.keys.has('KeyS') || rig.keys.has('ArrowDown');
    if (backward && !forward) return 'Walk Back';
    if (rig.keys.has('ShiftLeft') || rig.keys.has('ShiftRight')) return 'Sprint';
    return rig.moveSpeed > 8 ? 'Run' : 'Walk';
  }

  update(dt) {
    const rig = this.rig;
    const visible = this.settings.avatar && rig.walking && !rig.firstPerson;
    this.group.visible = visible;
    this.group.position.set(rig.pos.x, rig.pos.y, rig.pos.z);
    this.group.rotation.y = rig.yaw + PI;
    if (!visible) return;

    const selected = this.settings.animation;
    const name = selected === 'Auto' ? this.automaticClip() : selected;
    this.play(name);
    const action = this.actions[name];
    if (action) {
      // Match the reference clips' ground speed to the game's movement speed.
      // Manual clips retain their authored playback speed.
      action.timeScale = selected === 'Auto' && name !== 'Idle' && this.clipSpeeds[name]
        ? clamp(rig.moveSpeed / this.clipSpeeds[name], .65, 3.5)
        : 1;
    }

    this.mixer.update(dt);
    this.group.updateMatrixWorld(true);

    const clipName = this.current?.getClip().name || name;
    this.heldSword.visible = clipName === 'Sword Slash';
    this.heldGun.visible = clipName === 'Pistol Aim';

    // The reference adds a small wind impulse while locomoting. Keep its cloth
    // and hair simulation at full quality, but only while the avatar is shown.
    const speed = selected === 'Auto' ? rig.moveSpeed : 0;
    const wind = Math.max(0, speed) * .004 * dt;
    for (const simulation of [this.coat, this.sash, this.hair]) {
      for (const point of simulation.pts) if (!point.pin) point.o.z += wind;
    }

    // Verlet simulation is intentionally run at the reference's 60 Hz step.
    this.simAccumulator += Math.min(dt, .05);
    const inverseCharacter = this.char.matrixWorld.clone().invert();
    while (this.simAccumulator >= 1 / 60) {
      for (const collider of this.colliders) {
        collider.A.setFromMatrixPosition(this.B[collider.a].matrixWorld).applyMatrix4(inverseCharacter);
        collider.Bp.setFromMatrixPosition(this.B[collider.b].matrixWorld).applyMatrix4(inverseCharacter);
        if (collider.a === 'head') {
          collider.A.y += .06;
          collider.Bp.y += .06;
        }
      }
      this.coat.step();
      this.sash.step();
      this.hair.step();
      this.simAccumulator -= 1 / 60;
    }
    this.coat.draw();
    this.sash.draw();
    this.drawHair();
  }
}
