import {Molecule, readModel} from "./molecule.js";
import {NucleotideMap} from "./nucleotide-map.js";

const BASE_ORDER = ["A", "G", "C", "T", "U"];
const UI_SURFACES = [
    "overviewPanel", "overviewToggle", "inspectPanel", "inspectToggle", "parameterPanel",
    "modePanel", "modeDNA", "modeRNA", "refreshBtn", "audioBtn", "menuBtn", "shareBtn", "fullScreenBtn"
];
const clamp = (value,min,max) => Math.max(min,Math.min(max,value));

class Viewer {
    constructor(runtime, assets) {
        this.runtime = runtime;
        this.assets = assets;
        this.layer = runtime.layout.getLayer("Model");
        this.controls = UI_SURFACES.map(name => runtime.objects[name].getFirstInstance());
        this.map = new NucleotideMap(runtime, this.controls);
        this.pointers = new Map();
        this.models = [];
        this.mode = -1;
        this.disposed = false;
        this.draw = ({renderer}) => this.model?.draw(renderer, this.view);
        this.layer.addEventListener("afterdraw", this.draw);
        this.switchModel(runtime.globalVars.MoleculeMode);
    }
    switchModel(mode) {
        this.mode = mode;
        this.map.setMode(mode);
        this.model = null;
        this.pointers.clear();
        this.view = {yaw: -0.79549, pitch: 0.34275, x: 960, y: 540, zoom: 1};
        this.assets[mode].then(data => {
            if (this.disposed || this.mode !== mode) return;
            const model = this.models[mode] ??= new Molecule(data, this.runtime.renderer, mode === 1);
            model.selected = null;
            model.setPose(this.runtime.globalVars.Fold);
            this.model = model;
            this.redraw();
        });
    }
    redraw() {
        if (this.model) this.model.dirty = true;
        this.runtime.sdk.updateRender();
    }
    tick() {
        const state = this.runtime.globalVars;
        if (state.MoleculeMode !== this.mode) this.switchModel(state.MoleculeMode);
        if (!this.model) return;
        if (this.model.pose !== state.Fold) {
            this.model.setPose(state.Fold);
            this.redraw();
        }
        if (state.AutoSpin && !this.pointers.size) {
            // One revolution in 28 seconds. The fold is exclusively slider-driven.
            this.view.yaw = (this.view.yaw + this.runtime.dt * 2*Math.PI/28) % (2*Math.PI);
            this.redraw();
        }
    }
    point(event) {
        return this.layer.cssPxToLayer(event.clientX,event.clientY);
    }
    overUI(x,y) {
        return this.controls.some(item => item.isVisible && item.containsPoint(x,y));
    }
    down(event) {
        if (!this.model || (event.button !== 0 && event.button !== -1)) return;
        const [x,y] = this.point(event);
        if (x<0 || x>1920 || y<0 || y>1080 || this.overUI(x,y)) return;
        this.pointers.set(event.pointerId,{x,y, startX:x,startY:y, dragged:false});
        if (this.pointers.size > 1)
            for (const pointer of this.pointers.values()) pointer.dragged = true;
    }
    move(event) {
        const pointer = this.pointers.get(event.pointerId);
        if (!pointer) return;
        const [x,y] = this.point(event);
        const other = [...this.pointers.values()].find(entry => entry !== pointer);
        if (other) {
            const oldSpan = Math.hypot(pointer.x-other.x,pointer.y-other.y);
            const newSpan = Math.hypot(x-other.x,y-other.y);
            if (oldSpan>1 && newSpan>1) this.zoom(newSpan/oldSpan);
        } else {
            if (!pointer.dragged && Math.hypot(x-pointer.startX,y-pointer.startY)<5) return;
            pointer.dragged = true;
            this.view.yaw += (x-pointer.x)*0.007;
            this.view.pitch = clamp(this.view.pitch+(y-pointer.y)*0.006,-Math.PI/2,Math.PI/2);
            this.redraw();
        }
        pointer.x=x;
        pointer.y=y;
    }
    up(event) {
        const pointer = this.pointers.get(event.pointerId);
        if (!pointer) return;
        this.pointers.delete(event.pointerId);
        const [x,y] = this.point(event);
        if (pointer.dragged || Math.hypot(x-pointer.startX,y-pointer.startY)>7 || this.overUI(x,y)) return;
        const part = this.model?.pick(x,y,this.view);
        if (!part) return;
        this.model.selected=part;
        const card = BASE_ORDER.indexOf(part.base) + (part.kind === "backbone" ? 5 : 0);
        this.runtime.callFunction("ShowCard",card);
        this.redraw();
    }
    zoom(factor) {
        // Both pinch and wheel scale the strand about the middle of the stage.
        // At the minimum zoom both tips fit above the fold controls.
        const scale = clamp(this.view.zoom * factor, 0.45, 3.6);
        if (scale === this.view.zoom) return;
        this.view.zoom = scale;
        this.redraw();
    }
    wheel(event) {
        if (!this.model) return;
        const [x,y]=this.point(event);
        if (this.overUI(x,y)) return;
        const units=event.deltaMode===1 ? 16 : event.deltaMode===2 ? 360 : 1;
        this.zoom(Math.exp(clamp(-event.deltaY*units*0.0016,-0.65,0.65)));
    }
    dispose() {
        this.disposed = true;
        this.layer.removeEventListener("afterdraw",this.draw);
        this.map.dispose();
        for (const model of this.models) model?.dispose();
        this.pointers.clear();
    }
}

runOnStartup(runtime => {
    let assets, viewer;
    runtime.addEventListener("beforeprojectstart", () => {
        assets = ["dna-mesh.bin","rna-mesh.bin"].map(async file => {
            const url = await runtime.assets.getProjectFileUrl(file);
            const response = await fetch(url);
            if (!response.ok) throw new Error(file + " yüklenemedi (" + response.status + ")");
            return readModel(await response.arrayBuffer());
        });
    });
    runtime.addEventListener("afteranylayoutstart", ({layout}) => {
        if (layout.name==="game") viewer = new Viewer(runtime,assets);
    });
    runtime.addEventListener("beforeanylayoutend", () => {
        viewer?.dispose();
        viewer = null;
    });
    runtime.addEventListener("tick", () => viewer?.tick());
    runtime.addEventListener("tick2", () => {
        viewer?.map.update(viewer.model, viewer.view);
    });
    runtime.addEventListener("pointerdown", e => viewer?.down(e));
    runtime.addEventListener("pointermove", e => viewer?.move(e));
    runtime.addEventListener("pointerup", e => viewer?.up(e));
    runtime.addEventListener("pointercancel", e => viewer?.pointers.delete(e.pointerId));
    runtime.addEventListener("suspend", () => viewer?.pointers.clear());
    runtime.addEventListener("wheel", e => viewer?.wheel(e));
});
