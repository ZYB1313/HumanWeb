/**
 * HumanWeb 配置
 *
 * 部署好 Cloudflare Worker 之后，把它的地址填在 proxyUrl 里，例如：
 *   proxyUrl: 'https://humanweb-proxy.你的子域.workers.dev',
 *
 * 在本机开发（localhost）时，总是使用开发服务器自带的 /proxy，不会用到这里的地址。
 * 线上留空时，只能打开本站自带的示例页面。
 */
window.HW_CONFIG = {
  proxyUrl: 'https://humanweb-proxy.1820768.workers.dev',

  // 阅读模式用到的正文提取库（Mozilla Readability），从公共 CDN 按需加载
  readabilityUrl: 'https://cdn.jsdelivr.net/npm/@mozilla/readability@0.5.0/Readability.js',
};
