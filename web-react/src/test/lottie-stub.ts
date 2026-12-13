// Semi 的 Lottie 组件在导入时初始化 canvas 动画引擎；测试环境不需要它。
export default {
  loadAnimation: () => ({ destroy: () => {} }),
  setQuality: () => {},
};
