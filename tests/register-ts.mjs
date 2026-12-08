// 讓 Node 內建測試直接執行 src/ 的 TypeScript 模組（Node ≥ 22.18 內建型別剝除）。
// 專案原始碼以 Vite 慣例省略副檔名，此解析掛鉤在找不到模組時補上 .ts。
import { register } from 'node:module';

register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (err) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\\.[cm]?[jt]s$/.test(specifier)) {
      return next(specifier + '.ts', context);
    }
    throw err;
  }
}`),
  import.meta.url,
);
