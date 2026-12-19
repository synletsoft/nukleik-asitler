// Each base shares its model owner with the attached backbone. DNA's T-G-C-A
// strand is on the left of the drawing. The RNA mesh is viewed from its A end.
const DNA_OWNERS = [
    25, 27, 29, 31, 33, 35, 37, 39, 41, 43, 45, 47,
    1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23
];
const RNA_OWNERS = [23, 21, 19, 17, 15, 13, 11, 9, 7, 5, 3, 1];

export class NucleotideMap {
    constructor(runtime, controls) {
        this.diagram = runtime.objects.overviewDiagram.getFirstInstance();
        this.strands = [
            this.mapUnits(runtime.objects.dnaMapUnit, DNA_OWNERS),
            this.mapUnits(runtime.objects.rnaMapRow, RNA_OWNERS)
        ];
        // Owner IDs are bytes. A bit mask would alias DNA owners above 31.
        this.visibleOwners = new Uint8Array(256);
        this.width = runtime.layout.width;
        this.height = runtime.layout.height;
        this.controls = controls;
        this.controlMasks = new Map();
        this.renderer = runtime.renderer;
        this.ui = runtime.layout.getLayer("game");
        this.drawCaption = ({renderer}) => this.drawHydrogenLabel(renderer);
        this.ui.addEventListener("afterdraw", this.drawCaption);
    }

    // Draw a legible label under the last DNA pair at the same scale as the
    // panel, including during the slide transition. RNA has no bond caption.
    drawHydrogenLabel(renderer) {
        if (this.units !== this.strands[0] || this.diagram.x <= -200) return;
        if (!this.label) {
            const canvas = new OffscreenCanvas(800, 200);
            const ctx = canvas.getContext("2d");
            ctx.scale(2,2);
            ctx.fillStyle = "#222528";
            ctx.textAlign = "center";
            ctx.font = "bold 24px Calibri, Arial, sans-serif";
            ctx.fillText("Hidrojen Bağları", 203, 44, 234);
            ctx.font = "bold 32px Calibri, Arial, sans-serif";
            ctx.fillText("DNA Nükleik Asit", 196, 78, 268);
            ctx.fillRect(202, 7, 2, 14);
            ctx.beginPath();
            ctx.moveTo(203, 0);
            ctx.lineTo(208, 9);
            ctx.lineTo(198, 9);
            ctx.fill();
            this.label = renderer.createDynamicTexture(800, 200, {mipMap: false});
            renderer.updateTexture(canvas, this.label, {});
        }
        renderer.setAlphaBlendMode();
        renderer.setTextureFillMode();
        renderer.setColorRgba(1, 1, 1, 1);
        renderer.setTexture(this.label);
        renderer.rect2(this.diagram.x - 200, 980, this.diagram.x + 200, 1080);
    }

    dispose() {
        this.ui.removeEventListener("afterdraw", this.drawCaption);
        if (this.label) this.renderer.deleteTexture(this.label);
    }

    mapUnits(type, owners) {
        return type.getAllInstances().map(sprite => {
            const frame = sprite.animationFrame;
            return {
                sprite,
                offsetX: sprite.x - this.diagram.x,
                owner: owners[frame],
                colorFrame: frame,
                grayFrame: frame + owners.length
            };
        });
    }

    setMode(mode) {
        this.units = this.strands[mode];
        this.diagram.isVisible = mode === 1;
        for (const strand of this.strands) {
            for (const unit of strand) {
                unit.sprite.isVisible = strand === this.units;
                if (unit.sprite.isVisible) unit.sprite.animationFrame = unit.grayFrame;
            }
        }
        this.geometryVersion = -1;
    }

    // Record each control's painted area. Ignore transparent margins and soft
    // shadows: these are present in the PNG but leave the model in view.
    async readControlMask(frame) {
        const canvas = await frame.toCanvas();
        const {width, height} = canvas;
        const rgba = canvas.getContext("2d").getImageData(0, 0, width, height).data;
        const spans = [];
        for (let y = 0; y < height; y++) {
            const line = [];
            let start = -1;
            for (let x = 0; x <= width; x++) {
                const painted = x < width && rgba[(y * width + x) * 4 + 3] >= 128;
                if (painted && start < 0) start = x;
                if (!painted && start >= 0) {
                    line.push(start, x);
                    start = -1;
                }
            }
            spans.push(line);
        }
        this.controlMasks.set(frame, {width, height, spans});
        this.overlayKey = null;
    }

    updateOverlay() {
        const key = this.controls.map(c => [c.x, c.y, c.width, c.height, c.animationFrame, c.isVisible].join(",")).join("|");
        if (key === this.overlayKey) return false;
        this.overlayKey = key;
        this.covered ??= new Uint8Array(this.width * this.height);
        this.covered.fill(0);
        for (const c of this.controls) {
            if (!c.isVisible) continue;
            const frame = c.animation.getFrames()[c.animationFrame];
            if (!this.controlMasks.has(frame)) {
                this.controlMasks.set(frame, null);
                this.readControlMask(frame).catch(() => { /* Use the control bounds if the image cannot be read. */ });
            }
            const mask = this.controlMasks.get(frame);
            const box = c.getBoundingBox();
            const top = Math.max(0, Math.ceil(box.top - 0.5));
            const bottom = Math.min(this.height, Math.ceil(box.bottom - 0.5));
            for (let y = top; y < bottom; y++) {
                const index = y * this.width;
                if (!mask) {
                    const left = Math.max(0, Math.ceil(box.left - 0.5));
                    const right = Math.min(this.width, Math.ceil(box.right - 0.5));
                    if (right > left) this.covered.fill(1, index + left, index + right);
                    continue;
                }
                const spans = mask.spans[Math.floor((y + 0.5 - box.top) * mask.height / box.height)];
                for (let i = 0; i < spans.length; i += 2) {
                    const left = Math.max(0, Math.ceil(box.left + spans[i] * box.width / mask.width - 0.5));
                    const right = Math.min(this.width, Math.ceil(box.left + spans[i+1] * box.width / mask.width - 0.5));
                    if (right > left) this.covered.fill(1, index + left, index + right);
                }
            }
        }
        return true;
    }

    update(model, view) {
        for (const unit of this.units) {
            const x = this.diagram.x + unit.offsetX;
            if (unit.sprite.x !== x) unit.sprite.x = x;
        }
        if (!model || this.diagram.x + this.diagram.width / 2 <= 0) return;
        if (model.dirty) model.prepare(view);
        const overlayChanged = this.updateOverlay();
        if (this.geometryVersion !== model.projectionVersion) {
            this.paintOwners(model);
            this.geometryVersion = model.projectionVersion;
        } else if (!overlayChanged) return;

        const visible = this.visibleOwners;
        visible.fill(0);
        for (let y = this.top; y < this.bottom; y++) {
            const start = y * this.width;
            for (let i = start + this.left; i < start + this.right; i++) {
                const owner = this.pixels[i];
                if (owner && !this.covered[i]) visible[owner] = 1;
            }
        }
        for (const unit of this.units) {
            const frame = visible[unit.owner] ? unit.colorFrame : unit.grayFrame;
            if (unit.sprite.animationFrame !== frame) unit.sprite.animationFrame = frame;
        }
    }

    // Mirror the GPU depth test, including surfaces which occlude a base
    // without themselves lighting a row of the RNA diagram.
    paintOwners(model) {
        const {positions, indices} = model.mesh;
        const width = this.width, height = this.height;
        const pixels = this.pixels ??= new Uint8Array(width * height);
        const depth = this.depth ??= new Float32Array(width * height);
        pixels.fill(0);
        depth.fill(-Infinity);
        this.left = width; this.right = 0;
        this.top = height; this.bottom = 0;
        for (let i = 0; i < model.visibleCount; i += 3) {
            let a = 3 * indices[i], b = 3 * indices[i+1], c = 3 * indices[i+2];
            if (positions[a+1] > positions[b+1]) [a,b] = [b,a];
            if (positions[b+1] > positions[c+1]) [b,c] = [c,b];
            if (positions[a+1] > positions[b+1]) [a,b] = [b,a];
            const ax = positions[a], ay = positions[a+1], bx = positions[b], by = positions[b+1];
            const cx = positions[c], cy = positions[c+1];
            const top = Math.max(0, Math.ceil(ay - 0.5));
            const bottom = Math.min(height, Math.ceil(cy - 0.5));
            if (top >= bottom || Math.max(ax,bx,cx) <= 0 || Math.min(ax,bx,cx) >= width) continue;
            const part = model.data.parts[model.partForVertex[indices[i]]];
            const owner = model.isRNA && part.kind !== "base" ? 0 : Math.max(0, part.owner);
            const az = positions[a+2], bz = positions[b+2], cz = positions[c+2];
            const det = (bx-ax)*(cy-ay) - (by-ay)*(cx-ax);
            if (Math.abs(det) < 1e-9) continue;
            const dzdx = ((bz-az)*(cy-ay) - (cz-az)*(by-ay)) / det;
            const dzdy = ((bx-ax)*(cz-az) - (cx-ax)*(bz-az)) / det;
            const longSlope = (cx - ax) / (cy - ay);
            const upperSlope = by === ay ? 0 : (bx - ax) / (by - ay);
            const lowerSlope = cy === by ? 0 : (cx - bx) / (cy - by);
            this.top = Math.min(this.top, top); this.bottom = Math.max(this.bottom, bottom);
            this.left = Math.min(this.left, Math.max(0, Math.floor(Math.min(ax,bx,cx))));
            this.right = Math.max(this.right, Math.min(width, Math.ceil(Math.max(ax,bx,cx))));
            for (let y = top; y < bottom; y++) {
                const scan = y + 0.5;
                const x1 = ax + (scan - ay) * longSlope;
                const x2 = scan < by ? ax + (scan - ay) * upperSlope : bx + (scan - by) * lowerSlope;
                const left = Math.max(0, Math.ceil(Math.min(x1,x2) - 0.5));
                const right = Math.min(width, Math.ceil(Math.max(x1,x2) - 0.5));
                let z = az + dzdx*(left + 0.5 - ax) + dzdy*(scan - ay);
                for (let j = y*width+left, end = y*width+right; j < end; j++, z += dzdx) {
                    if (z <= depth[j]) continue;
                    depth[j] = z;
                    pixels[j] = owner;
                }
            }
        }
    }
}
