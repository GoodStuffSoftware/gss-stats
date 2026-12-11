import { createApp } from 'vue'
// grid-layout-plus ships its styles inlined in its components — no CSS import needed.
import './style.css'
import App from './App.vue'
import { installLockGuard } from './session'

installLockGuard()

createApp(App).mount('#app')
