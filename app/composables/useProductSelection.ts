/** 文件功能：跨页面保存黄金产品选择；偏好只影响页面查询，不改变两种产品的后台采集。 */
import { PRODUCT_CODE, PRODUCT_CODES, type ProductCode } from '../../shared/types'
export function useProductSelection() {
  const saved = useCookie<ProductCode>('golden-eyes-product', {
    default: () => PRODUCT_CODE,
    sameSite: 'lax',
    maxAge: 365 * 86400,
  })
  const product = useState<ProductCode>('selected-gold-product', () =>
    PRODUCT_CODES.includes(saved.value) ? saved.value : PRODUCT_CODE,
  )
  watch(product, (value) => {
    saved.value = value
  })
  return { product }
}
