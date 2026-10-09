<!-- 文件功能：参照 Liquid Glass 的位移、分通道色散和指针弹性，在导航本体采样背景；中心磨砂、边缘折射与前景文字分开处理。blur 调节中心模糊，elasticity 调节轻微移动，授权见 docs/第三方许可/liquid-glass-react.txt。 -->
<script setup lang="ts">
import { createGlassMaps, type GlassMaps } from '../utils/liquidGlass'
const props = withDefaults(
  defineProps<{
    cornerRadius?: number
    displacementScale?: number
    aberrationIntensity?: number
    blur?: number
    elasticity?: number
  }>(),
  {
    cornerRadius: 28,
    displacementScale: 48,
    aberrationIntensity: 2,
    blur: 20,
    elasticity: 0.12,
  },
)
const filterId = `glass-${useId().replaceAll(':', '')}`
const surface = ref<HTMLElement>()
const refractionEnabled = ref(false)
const maps = shallowRef<GlassMaps | null>(null)
const size = reactive({ width: 1, height: 1 })
const pointer = reactive({ x: 0, y: 0, active: false })
const reducedMotion = ref(false)
let observer: ResizeObserver | undefined
let motionQuery: MediaQueryList | undefined
let frame = 0
let geometry = ''
const radius = computed(() => Math.min(props.cornerRadius, size.width / 2, size.height / 2))
const surfaceStyle = computed(() => {
  const strength = pointer.active && !reducedMotion.value ? props.elasticity : 0
  const x = pointer.x * strength
  const y = pointer.y * strength
  return {
    '--glass-radius': `${props.cornerRadius}px`,
    '--glass-blur': `${props.blur}px`,
    '--glass-refraction': `url(#${filterId})`,
    '--glass-light-angle': `${135 + pointer.x * 35}deg`,
    '--glass-light-x': `${50 + pointer.x * 45}%`,
    '--glass-light-y': `${50 + pointer.y * 45}%`,
    '--glass-translate-x': `${x * 20}px`,
    '--glass-translate-y': `${y * 20}px`,
    '--glass-scale-x': 1 + Math.abs(x) * 0.08 - Math.abs(y) * 0.04,
    '--glass-scale-y': 1 + Math.abs(y) * 0.08 - Math.abs(x) * 0.04,
  }
})
/** 依据实际布局生成圆角镜片；不支持折射时保留磨砂背景和边缘高光。 */
function updateGeometry() {
  frame = 0
  const element = surface.value
  if (!element || element.clientWidth < 1 || element.clientHeight < 1) return
  size.width = element.clientWidth
  size.height = element.clientHeight
  const key = `${size.width}:${size.height}:${radius.value}`
  if (!refractionEnabled.value || key === geometry) return
  geometry = key
  try {
    maps.value = createGlassMaps(size.width, size.height, radius.value)
  } catch {
    refractionEnabled.value = false
    maps.value = null
  }
}
function queueGeometry() {
  if (!frame) frame = requestAnimationFrame(updateGeometry)
}
function movePointer(event: PointerEvent) {
  if (event.pointerType !== 'mouse' || reducedMotion.value || !surface.value) return
  const bounds = surface.value.getBoundingClientRect()
  pointer.x = Math.max(-1, Math.min(1, ((event.clientX - bounds.left) / bounds.width - 0.5) * 2))
  pointer.y = Math.max(-1, Math.min(1, ((event.clientY - bounds.top) / bounds.height - 0.5) * 2))
  pointer.active = true
}
function resetPointer() {
  Object.assign(pointer, { x: 0, y: 0, active: false })
}
function updateMotion() {
  reducedMotion.value = motionQuery?.matches ?? false
  if (reducedMotion.value) resetPointer()
}
onMounted(() => {
  // Chromium 支持在导航本体的 backdrop-filter 中直接使用 SVG；其他浏览器保持普通背景模糊。
  refractionEnabled.value =
    /Chrome|Chromium|Edg\//.test(navigator.userAgent) &&
    !/CriOS|EdgiOS|Firefox|FxiOS/.test(navigator.userAgent) &&
    CSS.supports('backdrop-filter', 'url(#glass-support)')
  motionQuery = matchMedia('(prefers-reduced-motion: reduce)')
  motionQuery.addEventListener('change', updateMotion)
  updateMotion()
  observer = new ResizeObserver(queueGeometry)
  observer.observe(surface.value!)
  updateGeometry()
})
watch(
  () => props.cornerRadius,
  () => {
    if (import.meta.client) queueGeometry()
  },
)
onBeforeUnmount(() => {
  observer?.disconnect()
  motionQuery?.removeEventListener('change', updateMotion)
  if (frame) cancelAnimationFrame(frame)
})
</script>
<template>
  <div
    ref="surface"
    :class="['glass-surface', { refractive: refractionEnabled && maps }]"
    :style="surfaceStyle"
    @pointermove="movePointer"
    @pointerleave="resetPointer"
    @pointercancel="resetPointer"
  >
    <svg
      v-if="maps"
      class="glass-filter"
      :width="size.width"
      :height="size.height"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <filter
          :id="filterId"
          filterUnits="userSpaceOnUse"
          x="-32"
          y="-32"
          :width="size.width + 64"
          :height="size.height + 64"
          color-interpolation-filters="sRGB"
        >
          <feImage
            :href="maps.displacement"
            x="0"
            y="0"
            :width="size.width"
            :height="size.height"
            preserveAspectRatio="none"
            result="displacement"
          />
          <feImage
            :href="maps.edgeMask"
            x="0"
            y="0"
            :width="size.width"
            :height="size.height"
            preserveAspectRatio="none"
            result="edge-mask"
          />
          <!-- 中心直接模糊真实背景；边缘保留较清晰的位移，形成透光镜片的厚度。 -->
          <feGaussianBlur in="SourceGraphic" :stdDeviation="blur" result="frosted-background" />
          <feDisplacementMap
            in="SourceGraphic"
            in2="displacement"
            :scale="displacementScale"
            xChannelSelector="R"
            yChannelSelector="B"
            result="red-displaced"
          />
          <feColorMatrix
            in="red-displaced"
            type="matrix"
            values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"
            result="red"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="displacement"
            :scale="displacementScale * (1 - aberrationIntensity * 0.05)"
            xChannelSelector="R"
            yChannelSelector="B"
            result="green-displaced"
          />
          <feColorMatrix
            in="green-displaced"
            type="matrix"
            values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"
            result="green"
          />
          <feDisplacementMap
            in="SourceGraphic"
            in2="displacement"
            :scale="displacementScale * (1 - aberrationIntensity * 0.1)"
            xChannelSelector="R"
            yChannelSelector="B"
            result="blue-displaced"
          />
          <feColorMatrix
            in="blue-displaced"
            type="matrix"
            values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"
            result="blue"
          />
          <feBlend in="green" in2="blue" mode="screen" result="green-blue" />
          <feBlend in="red" in2="green-blue" mode="screen" result="chromatic" />
          <feGaussianBlur in="chromatic" stdDeviation="3" result="soft-chromatic" />
          <feComposite in="soft-chromatic" in2="edge-mask" operator="in" result="refracted-edge" />
          <feComponentTransfer in="edge-mask" result="center-mask">
            <feFuncA type="table" tableValues="1 0" />
          </feComponentTransfer>
          <feComposite
            in="frosted-background"
            in2="center-mask"
            operator="in"
            result="frosted-center"
          />
          <!-- 遮罩互补相加，保持整层不透明，避免过渡区露出未经模糊的原背景。 -->
          <feComposite
            in="refracted-edge"
            in2="frosted-center"
            operator="arithmetic"
            k1="0"
            k2="1"
            k3="1"
            k4="0"
          />
        </filter>
      </defs>
    </svg>
    <div class="glass-tint" aria-hidden="true" />
    <div class="glass-bevel" aria-hidden="true" />
    <div class="glass-rim" aria-hidden="true" />
    <div class="glass-glint" aria-hidden="true" />
    <div class="glass-content"><slot /></div>
  </div>
</template>
