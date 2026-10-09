/** 文件功能：按实际圆角生成玻璃折射场与互补遮罩；参照参考项目着色器平滑贴图边界，避免突变形成灰色边带。 */
export interface GlassMaps {
  displacement: string
  edgeMask: string
}
/** 使用圆角边缘的法线和镜片曲线生成贴图；限制像素数量，窗口变化时生成一次，指针移动不重绘。 */
export function createGlassMaps(width: number, height: number, radius: number): GlassMaps | null {
  const resolution = Math.min(1, 1024 / width, Math.sqrt(220000 / (width * height)))
  const mapWidth = Math.max(1, Math.round(width * resolution))
  const mapHeight = Math.max(1, Math.round(height * resolution))
  const canvas = document.createElement('canvas')
  canvas.width = mapWidth
  canvas.height = mapHeight
  const context = canvas.getContext('2d')
  if (!context) return null
  const displacement = context.createImageData(mapWidth, mapHeight)
  const mask = context.createImageData(mapWidth, mapHeight)
  // 镜片限制在导航内侧约十二像素，中央留给清晰文字与较强磨砂。
  const bevel = Math.min(height / 6, Math.max(6, Math.min(12, radius * 0.35)))
  const halfWidth = width / 2
  const halfHeight = height / 2
  for (let y = 0; y < mapHeight; y++) {
    for (let x = 0; x < mapWidth; x++) {
      const px = ((x + 0.5) / mapWidth) * width - halfWidth
      const py = ((y + 0.5) / mapHeight) * height - halfHeight
      const qx = Math.abs(px) - halfWidth + radius
      const qy = Math.abs(py) - halfHeight + radius
      const ex = Math.max(qx, 0)
      const ey = Math.max(qy, 0)
      const cornerDistance = Math.hypot(ex, ey)
      const distance = Math.min(Math.max(qx, qy), 0) + cornerDistance - radius
      const depth = Math.max(0, -distance)
      const t = Math.min(1, depth / bevel)
      const insideEdge = distance <= 0 && depth < bevel
      const normalX =
        cornerDistance > 0 ? (ex / cornerDistance) * Math.sign(px) : qx > qy ? Math.sign(px) : 0
      const normalY =
        cornerDistance > 0 ? (ey / cornerDistance) * Math.sign(py) : qx > qy ? 0 : Math.sign(py)
      // 与参考项目一样在外侧两像素平滑位移；窄镜片弯折背景，不制造固定深色描边。
      const boundaryFade = Math.min(1, depth / 2)
      const lens = insideEdge ? Math.sin(t * Math.PI) ** 2 * 0.5 * boundaryFade : 0
      const fade = Math.min(1, Math.max(0, (t - 0.15) / 0.85))
      const edgeAlpha = insideEdge ? 0.7 * boundaryFade * (1 - fade * fade * (3 - 2 * fade)) : 0
      const offset = (y * mapWidth + x) * 4
      // SVG 以红色控制横向位移、蓝色控制纵向位移；128 接近中性灰。
      displacement.data[offset] = Math.round(128 - normalX * lens * 127)
      displacement.data[offset + 1] = Math.round(128 - normalY * lens * 127)
      displacement.data[offset + 2] = displacement.data[offset + 1]!
      displacement.data[offset + 3] = 255
      mask.data[offset] = 255
      mask.data[offset + 1] = 255
      mask.data[offset + 2] = 255
      mask.data[offset + 3] = Math.round(edgeAlpha * 255)
    }
  }
  context.putImageData(displacement, 0, 0)
  const displacementUrl = canvas.toDataURL()
  context.putImageData(mask, 0, 0)
  return { displacement: displacementUrl, edgeMask: canvas.toDataURL() }
}
