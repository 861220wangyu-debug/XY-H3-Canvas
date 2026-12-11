/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: { 900: '#08080b', 800: '#0c0c10', 700: '#121216', 600: '#16161b', 500: '#1d1d23' },
        line: { DEFAULT: 'rgba(255,255,255,.08)', strong: 'rgba(255,255,255,.16)' },
        brand: { 400: '#9d8cff', 500: '#7c5cff', 600: '#6035f0' },
        mint: '#4df2c8'
      },
      borderRadius: { xl2: '18px', xl3: '24px' },
      fontFamily: {
        sans: ['Inter', '"HarmonyOS Sans SC"', '"PingFang SC"', '"Microsoft YaHei"', 'sans-serif']
      }
    }
  },
  plugins: []
}
