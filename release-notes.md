## v2.0.2 Refatoração Completa

### Critical + Segurança

- Migrar FormApplication → classe simples (compatibilidade v14)
- Escape HTML em STUN URLs (correção XSS)
- Fix .catch() chain no benchmark STUN

### Lifecycle e Memory Leaks

- Hooks.once('shutdown') com cleanup de todos os recursos
- ReconnectManager.stop() com remoção de event listeners
- PlayerListUI.destroy() com Hooks.off()
- Interval ID armazenado para cleanup

### Performance

- Debounce ui.players.render() via requestAnimationFrame
- getAllUsers() retorna Map defensiva (cópia)
- Cache de settings via Hooks.on('updateSetting')
- Benchmark STUN sequencial (mais preciso)

### Arquitetura

- Constructor injection (GmPanel, WebRtcOptimizer)
- Handler duplicado extraído (handleSample)
- JournalLogger.#entries limitado a 500
- Validação de formato STUN servers
- Strings hardcoded internacionalizadas (22 chaves novas)

### Polish

- Sliding window loss% (últimos 20 ciclos)
- Magic numbers → constantes nomeadas
- Optional chaining consistente
- Fallback v12 removido
