import { Language, NodeTier } from '../types';

export interface TranslationDict {
  splash: {
    taglineLine1: string;
    taglineLine2: string;
    initializing: string;
    updatedLabel: string;
  };
  header: {
    subtitle: string;
    ollamaActive: string;
    ollamaOffline: string;
    tutorialButton: string;
    tutorialTooltip: string;
    settings: string;
    bannerNotDetectedPrefix: string;
    bannerNotDetectedMiddle: string;
    bannerNotDetectedSuffix: string;
    downloadOllama: string;
    retry: string;
    updateAvailable: string;
    updateAvailableVersion: (ver: string) => string;
    updatingNow: string;
    updateTooltip: (local: string, remote: string) => string;
    downloadUpdateTooltip: (local: string, remote: string) => string;
    vibeModeBtn: string;
    agentModeBtn: string;
    networkTabBtn: string;
    networkTabTooltip: string;
    tokenSpeedTooltip: string;
    backToIdeBtn: string;
    donateBtn: string;
    donateTooltip: string;
  };
  donate: {
    badge: string;
    title: string;
    paragraph1: string;
    paragraph2: string;
    paragraph3: string;
    listTitle: string;
    listItem1: string;
    listItem2: string;
    platformsTitle: string;
    kofiDesc: string;
    bmcDesc: string;
    thanksDesc: string;
    close: string;
  };
  chat: {
    title: string;
    subtitle: string;
    clearTooltip: string;
    modelLabel: string;
    localBadge: string;
    networkBadge: (count: number) => string;
    modelNodesCount: (count: number) => string;
    modelRemoteShort: string;
    modelRemoteLabel: string;
    routingLabel: string;
    routingLocal: string;
    routingAuto: string;
    routingNetwork: string;
    routingSwarm: string;
    routingTooltip: string;
    routingReadyWorkers: (count: number) => string;
    remoteWorkerActive: (name: string, tier: string, tflops: number) => string;
    networkCreditsSpent: (amount: string) => string;
    swarmCreditsSpent: (amount: string, count: number) => string;
    swarmParallelLabel: string;
    proportionalSplitTitle: string;
    welcomeMessage: string;
    quickPromptsTitle: string;
    quickPrompts: string[];
    singleBlockSent: string;
    multiBlocksSent: (count: number) => string;
    modelTag: string;
    generatingWith: string;
    inProgress: string;
    placeholderReady: string;
    placeholderNetworkReady: string;
    placeholderOffline: string;
    shiftEnterHint: string;
    generate: string;
    generating: string;
    stop: string;
    deepLoopLabel: string;
    deepLoopOff: string;
    deepLoopEco: string;
    deepLoopMax: string;
    deepLoopTooltip: string;
    phaseDraft: string;
    phaseAudit: string;
    phaseRefine: string;
    phasePlanning: string;
    phaseSwarm: string;
    phaseSynthesize: string;
    assemblyLineTitle: string;
    assemblyLocalTitle: string;
    sharedContractLabel: string;
    reassignedBadge: string;
    microtasksAssembled: (count: number) => string;
    localReassemblyBadge: string;
    passLabel: (pass: number, max: number) => string;
    earlyExitBadge: string;
    refinedBadge: string;
    directBadge: string;
    zeroCreditsLocal: string;
    e2eBadge: string;
    e2eShortBadge: string;
    unexpectedError: string;
    syndFallbackNote: string;
  };
  codeViewer: {
    emptyTitle: string;
    streamingBadge: string;
    loadingFile: string;
    linesActive: (count: number) => string;
    emptySubtitle: string;
    snippetLabel: (idx: number, lang: string) => string;
    preview: string;
    edit: string;
    copied: string;
    copy: string;
    save: string;
    saved: string;
    saveError: string;
    readyTitle: string;
    readyDescription: string;
    readyPill: string;
  };
  network: {
    title: string;
    coordinatorOnline: string;
    coordinatorOffline: string;
    refreshTooltip: string;
    creditsTitle: string;
    creditsTimeForComputeLabel: string;
    creditsFromPeersLabel: string;
    creditsSpentLabel: string;
    sharingActive: string;
    paused: string;
    ratePrefix: string;
    rateUnit: (rate: number, tier: NodeTier) => string;
    syncing: string;
    deactivateSharing: string;
    activateSharing: string;
    lastHeartbeat: string;
    nodeProfile: string;
    detecting: string;
    integratedNa: string;
    noDedicatedGpu: string;
    onlineNodes: string;
    sharingNodes: string;
    livePowerTitle: string;
    livePowerSubtitle: string;
    livePowerEstLabel: string;
    cpuBenchmarkLabel: string;
    nodeComputeLabel: string;
    cpuCoresLabel: string;
    ramTotalLabel: string;
    vramTotalLabel: string;
    activelySharingLabel: string;
    readyWorkersLabel: string;
    activeJobsLabel: string;
    workerReadyBadge: (count: number) => string;
    workerBusyBadge: (count: number) => string;
    liveTasksTitle: string;
    liveTasksEmpty: string;
    liveTasksYourTask: string;
    liveTasksPeerTask: string;
    liveTasksWaitingTokens: string;
    settlementsTitle: string;
    settlementsEmpty: string;
    settlementEarned: string;
    settlementSpent: string;
    settlementNetwork: string;
    verifiedIdentityBadge: string;
    workerE2eBadge: string;
    gpuTrainBadge: string;
    privacyTitle: string;
    privacyBody: string;
    leaderboardTitle: string;
    topCount: (count: number) => string;
    noNodes: string;
    startServerHint: string;
    youSuffix: string;
    statusSharing: string;
    statusOnline: string;
    statusOffline: string;
    tierDescriptions: Record<NodeTier, string>;
  };
  settings: {
    title: string;
    subtitle: string;
    tabGeneral: string;
    tabProfile: string;
    tabTraining: string;
    tabTutorial: string;
    sharingTitle: string;
    sharingDesc: (rate: number, tier: NodeTier) => string;
    privacyNoticeTitle: string;
    privacyNoticeBody: string;
    languageLabel: string;
    languageIt: string;
    languageEn: string;
    themeLabel: string;
    themeDark: string;
    themeBright: string;
    nodeNameLabel: string;
    nodeNamePlaceholder: string;
    serverUrlLabel: string;
    ollamaUrlLabel: string;
    engineApiKeyLabel: string;
    engineApiKeyPlaceholder: string;
    defaultModelLabel: string;
    tieringRulesTitle: string;
    tierS: string;
    tierA: string;
    tierB: string;
    tierC: string;
    cancel: string;
    save: string;
    saving: string;
  };
  engineAdvisor: {
    title: string;
    subtitle: string;
    allianceNote: string;
    bestMatchBadge: string;
    proNodeBadge: string;
    proPremiumTag: string;
    sizeLabel: string;
    installAndActivate: string;
    activateNow: string;
    readyBadge: string;
    downloadingBadge: string;
    recommendedBadge: string;
    cancelDownload: string;
    libraryLink: string;
    ollamaRequiredTitle: string;
    ollamaRequiredDesc: string;
    downloadOllama: string;
    retryCheck: string;
    continueToApp: string;
  };
  tutorial: {
    badge: string;
    title: string;
    subtitle: string;
    close: string;
    tabManifesto: string;
    tabHowItWorks: string;
    tabEarn: string;
    tabSpend: string;
    manifestoSlogan: string;
    manifestoPitch: string;
    manifestoCards: Array<{
      title: string;
      desc: string;
    }>;
    howIntro: string;
    howPanels: Array<{
      step: string;
      title: string;
      desc: string;
    }>;
    howEngineTitle: string;
    howEngineBody: string;
    earnIntro: string;
    earnMethod1Title: string;
    earnMethod1Body: string;
    earnTierHeaders: {
      tier: string;
      hardware: string;
      rate: string;
    };
    earnTiers: Array<{
      tier: string;
      hardware: string;
      rate: string;
    }>;
    earnMethod2Title: string;
    earnMethod2Body: string;
    earnPrivacyTitle: string;
    earnPrivacyBody: string;
    spendIntro: string;
    spendModes: Array<{
      badge: string;
      title: string;
      cost: string;
      desc: string;
    }>;
    spendAssemblyTitle: string;
    spendAssemblySteps: string[];
    spendCostTitle: string;
    spendCostFormula: string;
    spendCostExample: string;
    stepCounter: (current: number, total: number) => string;
    prev: string;
    next: string;
    startCoding: string;
  };
  agent: {
    explorerTitle: string;
    openProject: string;
    closeProject: string;
    closeProjectPendingConfirm: string;
    refreshTree: string;
    filesLabel: string;
    linesLabel: string;
    pendingBadge: string;
    acceptAll: string;
    undoBtn: string;
    rollbackTooltip: string;
    emptyExplorerTitle: string;
    emptyExplorerDesc: string;
    ragChunksLabel: string;
    ragSemanticBadge: string;
    ragBm25Badge: string;
    ragReindexTooltip: string;
    ragIndexingLabel: string;
    ragInstallEmbedBtn: string;
    editorEmptyProjectTitle: string;
    editorEmptyProjectDesc: string;
    editorSelectFileTitle: string;
    editorSelectFileDesc: string;
    statusNewFile: string;
    statusDeleted: string;
    statusPending: string;
    statusAccepted: string;
    savedLabel: string;
    createFileBtn: string;
    acceptChangeBtn: string;
    rejectChangeBtn: string;
    editManuallyBtn: string;
    saveFileBtn: string;
    viewDiffBtn: string;
    openNativeDiffBtn: string;
    commitChangesBtn: string;
    fileMarkedDeleted: string;
    chatTitle: string;
    chatSubtitle: string;
    semiAutoLabel: string;
    fullAutoLabel: string;
    fullAutoWarning: string;
    agentWelcomeTitle: string;
    agentWelcomeBody: string;
    youLabel: string;
    planBadge: string;
    proceedBtn: string;
    cancelBtn: string;
    executingPlan: string;
    planDone: string;
    planCancelled: string;
    chatPlaceholderReady: string;
    chatPlaceholderNoProject: string;
    terminalTitle: string;
    terminalWhitelistNote: string;
    terminalEmpty: string;
    terminalDisabledPlaceholder: string;
    refreshedBadge: string;
    closeTabTooltip: string;
    terminalErrorsHeader: string;
    fixErrorWithAi: string;
    scratchpadSnippetsTitle: string;
    openProjectCta: string;
    scratchpadEmptyTitle: string;
    scratchpadEmptyDesc: string;
    chatScratchpadModeBadge: string;
    terminalTab: string;
    networkTab: string;
    headerShareOn: string;
    headerShareOff: string;
    attachFilesTooltip: string;
    thinkingPanelTitle: string;
    dropToAttachHint: string;
    terminalExpandTooltip: string;
    terminalCollapseTooltip: string;
    noVisionModelNote: string;
    inlineEditBtn: string;
    inlineEditPlaceholder: string;
    inlineEditApply: string;
    inlineEditApplying: string;
    inlineEditScopeFile: string;
    inlineEditScopeLines: (start: number, end: number) => string;
  };
  debug: {
    title: string;
    subtitle: string;
    shortcutHint: string;
    headerTooltip: string;
    filterAll: string;
    filterError: string;
    filterWarn: string;
    filterInfo: string;
    searchPlaceholder: string;
    copyReport: string;
    copied: string;
    clearLogs: string;
    emptyState: string;
    askAiFix: string;
    copyEntry: string;
    runtimeLabel: string;
  };
}

export const TRANSLATIONS: Record<Language, TranslationDict> = {
  it: {
    splash: {
      taglineLine1: 'SYND: The Alliance They Can’t Control.',
      taglineLine2: 'One Machine is a Tool. The Syndicate is a Weapon.',
      initializing: 'Inizializzazione nodo locale anonimo...',
      updatedLabel: 'Aggiornato il',
    },
    header: {
      subtitle: 'Vibe Coding Decentralizzato',
      ollamaActive: 'Attivo',
      ollamaOffline: 'Ollama Offline',
      tutorialButton: 'Tutorial & Manifesto',
      tutorialTooltip: 'Guida per principianti: Manifesto, Crediti SYND e come generare task',
      settings: 'Impostazioni',
      bannerNotDetectedPrefix: 'Ollama non rilevato su',
      bannerNotDetectedMiddle: 'Installalo e avvialo, poi esegui',
      bannerNotDetectedSuffix: 'per generare codice in locale.',
      downloadOllama: 'Scarica Ollama',
      retry: 'Riprova',
      updateAvailable: 'Aggiornamento disponibile',
      updateAvailableVersion: (ver) => `Aggiornamento v${ver}`,
      updatingNow: 'Aggiornamento...',
      updateTooltip: (local, remote) =>
        `Nuova versione su GitHub (${local} → ${remote}). Clicca per chiudere, aggiornare e riavviare Syndicate AI automaticamente.`,
      downloadUpdateTooltip: (local, remote) =>
        `Nuova release disponibile (${local} → ${remote}). Clicca per aprire la pagina GitHub Releases e scaricare il nuovo installer.`,
      vibeModeBtn: 'Vibe Coding',
      agentModeBtn: 'Agent Mode',
      networkTabBtn: 'Rete & Crediti',
      networkTabTooltip: 'Apri o chiudi la scheda dedicata di Sharing Mode, Crediti SYND, Potenza Live e Classifica',
      tokenSpeedTooltip: 'Velocità di generazione live (token al secondo) del modello in esecuzione',
      backToIdeBtn: 'Torna all’IDE',
      donateBtn: 'Donate',
      donateTooltip: 'Supporta Syndicate AI e il Data Center della community',
    },
    donate: {
      badge: '100% Open Source & Indipendente',
      title: 'Mantieni Syndicate AI Libero e Indipendente',
      paragraph1:
        "Syndicate AI rimarrà sempre gratuito, open-source e senza tracciamento. Ma l'indipendenza ha un costo.",
      paragraph2:
        "Lo sviluppo continuo e il mantenimento dell'infrastruttura P2P richiedono tempo e risorse concrete. Inoltre, stiamo costruendo un piccolo Data Center dedicato esclusivamente alla rete Syndicate, per garantire massima velocità, resilienza e zero dipendenze dalle Big Tech.",
      paragraph3:
        'Se credi in un futuro del coding nelle mani degli sviluppatori, considera un contributo.',
      listTitle: 'Ogni donazione va direttamente in:',
      listItem1: 'Sviluppo e manutenzione del software.',
      listItem2: 'Acquisto hardware per il Data Center della community.',
      platformsTitle: 'Scegli una piattaforma per contribuire',
      kofiDesc: 'Supporto rapido o mensile senza commissioni sul creatore',
      bmcDesc: 'Offri un caffè per sostenere sviluppo e server P2P',
      thanksDesc: 'Sponsorizzazione diretta per progetti open-source',
      close: 'Chiudi',
    },
    chat: {
      title: 'Vibe Coding Chat',
      subtitle: 'Generazione AI 100% locale',
      clearTooltip: 'Pulisci conversazione',
      modelLabel: 'Modello:',
      localBadge: 'Locale',
      networkBadge: (count) => `Rete (${count})`,
      modelNodesCount: (count) => (count === 1 ? '1 nodo' : `${count} nodi`),
      modelRemoteShort: 'rete',
      modelRemoteLabel: 'Rete',
      routingLabel: 'Routing:',
      routingLocal: 'Locale',
      routingAuto: 'Auto',
      routingNetwork: 'Rete',
      routingSwarm: 'Swarm',
      routingTooltip:
        'Locale = solo il tuo PC (0 SYND). Auto = locale se hai il modello, altrimenti Rete. Rete = 1 nodo alla volta. Swarm = Catena di Montaggio: assegna un Hash al task, lo spezza in micro-task paralleli sui nodi live con contratto condiviso e riassegnazione automatica, poi li ricompone sul tuo PC.',
      routingReadyWorkers: (count) => `${count} nodi pronti`,
      remoteWorkerActive: (name, tier, tflops) =>
        `Nodo ${name} (Tier ${tier} • ${tflops.toFixed(2)} TFLOPS)`,
      networkCreditsSpent: (amount) => `-${amount} SYND • Rete`,
      swarmCreditsSpent: (amount, count) => `-${amount} SYND • Swarm (${count} nodi)`,
      swarmParallelLabel: 'Swarm Parallelo Live (Fan-Out):',
      proportionalSplitTitle: 'Ripartizione potenza & crediti:',
      welcomeMessage:
        'Ciao! Sono **Syndai**, il tuo assistente per il Vibe Coding decentralizzato.\n\nOgni nuova macchina riceve **20 SYND di benvenuto** per testare subito la rete. Scegli **Locale** per generare sul tuo Ollama (0 SYND), oppure **Auto / Rete SYND** per instradare i task sui nodi live pagando direttamente al nodo che esegue il lavoro (`Tier Factor (TF) × secondi`).',
      quickPromptsTitle: 'Prompt rapidi:',
      quickPrompts: [
        'Crea una funzione JS per calcolare la fattoriale',
        'Scrivi un hook React per il debounce di una ricerca',
        'Crea un endpoint Express con validazione JSON in TypeScript',
        'Scrivi una funzione Rust che legge un file CSV e somma una colonna',
      ],
      singleBlockSent: '1 blocco di codice inviato al Code Viewer',
      multiBlocksSent: (count) => `${count} blocchi di codice inviati al Code Viewer`,
      modelTag: 'Modello:',
      generatingWith: 'Elaborazione con',
      inProgress: 'in corso...',
      placeholderReady: 'Descrivi cosa vuoi programmare... (Invio per inviare)',
      placeholderNetworkReady:
        'Ollama locale offline: invierò sulla Rete SYND... (Invio per inviare)',
      placeholderOffline: 'Avvia Ollama o attiva nodi Rete SYND...',
      shiftEnterHint: 'Shift+Invio per andare a capo',
      generate: 'Genera',
      generating: 'Genero...',
      stop: 'Stop',
      deepLoopLabel: 'Verifica (Audit):',
      deepLoopOff: 'Off',
      deepLoopEco: 'On',
      deepLoopMax: 'On',
      deepLoopTooltip:
        'Off = massima velocità e zero sprechi di crediti. On = aggiunge un controllo qualitativo extra dopo la generazione.',
      phaseDraft: 'Bozza veloce...',
      phaseAudit: 'Micro-Audit codice...',
      phaseRefine: 'Rifinitura chirurgica...',
      phasePlanning: 'Capofficina: scomposizione micro-task...',
      phaseSwarm: 'Swarm parallelo in corso...',
      phaseSynthesize: 'Ricomposizione soluzione finale...',
      assemblyLineTitle: 'Catena di Montaggio SYND (Micro-Task):',
      assemblyLocalTitle: 'Catena di Montaggio Locale (0 nodi remoti • 0 SYND):',
      sharedContractLabel: 'Contratto condiviso:',
      reassignedBadge: '↻ riassegnato',
      microtasksAssembled: (count) => `${count} micro-task ricomposti`,
      localReassemblyBadge: 'Ricomposto in locale',
      passLabel: (pass, max) => `Pass ${pass}/${max}`,
      earlyExitBadge: 'Early Exit ✓',
      refinedBadge: 'Rifinito',
      directBadge: 'Diretto',
      zeroCreditsLocal: '0 SYND • Locale',
      e2eBadge: 'E2E AES-256',
      e2eShortBadge: 'E2E',
      unexpectedError: 'Errore imprevisto durante la generazione con Ollama.',
      syndFallbackNote:
        'Suggerimento: scegli un modello con badge Rete (ospitato da altri nodi online), passa a modalità Auto/Locale, oppure verifica che il nodo worker abbia RAM/Ollama pronti per quel modello.',
    },
    codeViewer: {
      emptyTitle: 'Code Workspace',
      streamingBadge: 'Streaming',
      loadingFile: 'Caricamento file...',
      linesActive: (count) => `${count} righe • Syntax Highlighting attivo`,
      emptySubtitle: 'Il codice generato apparirà qui in tempo reale',
      snippetLabel: (idx, lang) => `Snippet #${idx + 1} (${lang})`,
      preview: 'Anteprima',
      edit: 'Modifica',
      copied: 'Copiato!',
      copy: 'Copia',
      save: 'Salva',
      saved: 'Salvato!',
      saveError: 'Impossibile salvare il file.',
      readyTitle: 'Pronto per il Vibe Coding',
      readyDescription:
        'Invia una richiesta nella chat a sinistra. Il codice generato dal tuo modello Ollama locale verrà estratto automaticamente qui con evidenziazione della sintassi.',
      readyPill: 'Esecuzione 100% locale e privata • Zero dati personali inviati',
    },
    network: {
      title: 'Rete SYNDICATE AI & Crediti',
      coordinatorOnline: 'Coordinatore connesso',
      coordinatorOffline: 'Coordinatore offline',
      refreshTooltip: 'Aggiorna classifica e potenza live',
      creditsTitle: 'Crediti SYND',
      creditsTimeForComputeLabel: 'Time-for-Compute',
      creditsFromPeersLabel: 'Da altri nodi',
      creditsSpentLabel: 'Spesi',
      sharingActive: 'Sharing Attivo',
      paused: 'In Pausa',
      ratePrefix: 'Tariffa Time-for-Compute:',
      rateUnit: (rate, tier) => `+${rate.toFixed(2)} SYND / min (Tier ${tier})`,
      syncing: 'Sincronizzazione...',
      deactivateSharing: 'Disattiva Sharing Mode',
      activateSharing: 'Attiva Sharing Mode',
      lastHeartbeat: 'Ultimo heartbeat:',
      nodeProfile: 'Profilo Nodo Anonimo',
      detecting: 'Rilevamento...',
      integratedNa: 'Integrata / N.D.',
      noDedicatedGpu: 'Nessuna GPU dedicata',
      onlineNodes: 'Nodi Online',
      sharingNodes: 'In Sharing',
      livePowerTitle: 'Potenza Live SYNDICATE AI',
      livePowerSubtitle: 'Benchmark CPU reale + calibrazione per classe GPU',
      livePowerEstLabel: 'Potenza Calibrata',
      cpuBenchmarkLabel: 'Benchmark CPU',
      nodeComputeLabel: 'Potenza Nodo',
      cpuCoresLabel: 'Core CPU',
      ramTotalLabel: 'RAM Live',
      vramTotalLabel: 'GPU VRAM',
      activelySharingLabel: 'In sharing attivo:',
      readyWorkersLabel: 'Worker pronti',
      activeJobsLabel: 'Job remoti attivi',
      workerReadyBadge: (count) => `Worker pronto • ${count} modelli`,
      workerBusyBadge: (count) => `${count} job in esecuzione`,
      liveTasksTitle: 'Nodi al lavoro in diretta',
      liveTasksEmpty: 'Nessun nodo remoto impegnato ora. Lancia un task in Rete, Auto o Swarm per monitorarlo live.',
      liveTasksYourTask: 'Tuo task',
      liveTasksPeerTask: 'Rete',
      liveTasksWaitingTokens: 'Avvio modello / attesa primi token…',
      settlementsTitle: 'Task & Accrediti Live',
      settlementsEmpty: 'Nessun task distribuito completato finora.',
      settlementEarned: 'Ricevuti',
      settlementSpent: 'Usati',
      settlementNetwork: 'Rete',
      verifiedIdentityBadge: 'Identità ECDSA verificata',
      workerE2eBadge: 'Canale E2E cifrato attivo',
      gpuTrainBadge: 'Nodo GPU pronto per fine-tuning LoRA/QLoRA E2E',
      privacyTitle: 'Zero Dati Personali',
      privacyBody:
        'Syndicate AI non legge né registra dati personali, IP, hostname o cronologia. In modalità Locale i prompt restano sul tuo PC; in Rete/Swarm sono cifrati End-to-End (ECDH P-256 + AES-256-GCM) tra te e il worker: il coordinatore vede solo ciphertext.',
      leaderboardTitle: 'Leaderboard Nodi Live',
      topCount: (count) => `${count} live`,
      noNodes: 'Nessun nodo attivo live al momento.',
      startServerHint: 'Avvia il server per vedere la classifica live.',
      youSuffix: '(Tu)',
      statusSharing: 'Sharing attivo',
      statusOnline: 'Online',
      statusOffline: 'Offline',
      tierDescriptions: {
        S: 'RAM >= 64 GB o GPU VRAM >= 24 GB',
        A: 'RAM >= 32 GB o GPU VRAM >= 12 GB',
        B: 'RAM >= 16 GB',
        C: 'Configurazione base',
      },
    },
    settings: {
      title: 'Impostazioni Nodo & AI',
      subtitle: 'Configura lingua, condivisione risorse, server SYND e Ollama',
      tabGeneral: 'Generale',
      tabProfile: 'Profilo',
      tabTraining: 'Fine-Tuning LoRA',
      tabTutorial: 'Tutorial & Manifesto',
      sharingTitle: 'Condivisione Risorse (Sharing Mode)',
      sharingDesc: (rate, tier) =>
        `Attiva a ogni avvio: GPU, CPU e RAM possono eseguire task remoti finché la condivisione resta attiva. Accumuli ${rate.toFixed(2)} Crediti SYND/min (Tier ${tier}); puoi disattivarla qui fino al prossimo avvio.`,
      privacyNoticeTitle: 'Garanzia Privacy-by-Design',
      privacyNoticeBody:
        'Usa un alias anonimo: Syndicate AI non raccoglie email, IP, nome dispositivo, prompt o codice.',
      languageLabel: 'Lingua Interfaccia',
      languageIt: 'Italiano',
      languageEn: 'English',
      themeLabel: 'Tema Interfaccia',
      themeDark: 'Dark',
      themeBright: 'Bright',
      nodeNameLabel: 'Alias Anonimo Nodo',
      nodeNamePlaceholder: 'Es. SYND-Alpha-01',
      serverUrlLabel: 'URL Server di Coordinamento SYND',
      ollamaUrlLabel: 'Endpoint Engine Locale (Ollama / vLLM)',
      engineApiKeyLabel: 'API Key Endpoint OpenAI / vLLM (opzionale)',
      engineApiKeyPlaceholder: 'sk-... (lascia vuoto per Ollama locale)',
      defaultModelLabel: 'Modello Predefinito',
      tieringRulesTitle: 'Regole Tiering MVP:',
      tierS: 'Tier S: RAM >= 64GB o VRAM >= 24GB (+0.20/min)',
      tierA: 'Tier A: RAM >= 32GB o VRAM >= 12GB (+0.15/min)',
      tierB: 'Tier B: RAM >= 16GB (+0.10/min)',
      tierC: 'Tier C: Tutto il resto (+0.05/min)',
      cancel: 'Annulla',
      save: 'Salva Impostazioni',
      saving: 'Salvataggio...',
    },
    engineAdvisor: {
      title: 'SYND ha analizzato il tuo nodo.',
      subtitle: 'Per ottenere il massimo dal Vibe Coding, ti consigliamo questo motore:',
      allianceNote: 'Questo è il motore giusto per TE.',
      bestMatchBadge: 'Best Match for your Hardware',
      proNodeBadge: 'Pro Node Detected',
      proPremiumTag: 'Scelta Premium DeepSeek-V2',
      sizeLabel: 'Dimensione',
      installAndActivate: 'Install & Activate Engine',
      activateNow: 'Attiva Motore',
      readyBadge: 'Ready • Attivo',
      downloadingBadge: 'Downloading',
      recommendedBadge: 'Recommended',
      cancelDownload: 'Annulla',
      libraryLink: 'Vedi tutti i motori disponibili su Ollama Library',
      ollamaRequiredTitle: 'Ollama is required to run SYND Engines',
      ollamaRequiredDesc:
        'Installa o avvia Ollama in locale per scaricare e attivare i motori AI consigliati dal Sindacato.',
      downloadOllama: 'Download Ollama',
      retryCheck: 'Ricontrolla',
      continueToApp: 'Entra nel Workspace',
    },
    tutorial: {
      badge: 'GUIDA & MANIFESTO',
      title: 'Benvenuto in Syndicate AI',
      subtitle: 'Tutto quello che ti serve per iniziare: la nostra missione, i Crediti SYND e come far lavorare l’AI.',
      close: 'Chiudi',
      tabManifesto: '1. Manifesto',
      tabHowItWorks: '2. Come Funziona',
      tabEarn: '3. Guadagna Crediti',
      tabSpend: '4. Genera Task',
      manifestoSlogan: '“One Machine is a Tool. The Syndicate is a Weapon.”',
      manifestoPitch:
        'Cursor e Copilot affittano la tua intelligenza alle Big Tech, trasformando il tuo codice proprietario nel loro addestramento. SYND è il primo Sindacato di sviluppatori: unisci la potenza idle del tuo hardware alla community, esegui AI locale e distribuita a privacy radicale, e trasforma ogni riga in codice davvero tuo.',
      manifestoCards: [
        {
          title: 'Codice Davvero Tuo',
          desc: 'Nessun abbonamento mensile, nessun cloud proprietario, nessun addestramento sui tuoi sorgenti: ogni riga generata resta sotto il tuo pieno controllo.',
        },
        {
          title: 'Privacy Radicale (Zero Dati Personali)',
          desc: 'Nessun account, email, nome o IP tracciato. In Locale nulla esce dal tuo PC; in Rete i task vengono spezzati in micro-pezzi cifrati End-to-End.',
        },
        {
          title: 'Potenza Collettiva del Sindacato',
          desc: 'Anche un normale portatile contribuisce: quando non usi il PC condividi la tua potenza libera e in cambio accedi alla potenza unita della community.',
        },
      ],
      howIntro:
        'Syndicate AI è pensato per essere semplicissimo anche se è la tua prima volta con l’AI locale. La schermata è divisa in tre aree chiare:',
      howPanels: [
        {
          step: 'Sinistra · Chat & Regia',
          title: 'Descrivi cosa vuoi creare',
          desc: 'Scegli il modello AI (es. Qwen 2.5 Coder), seleziona la modalità di Routing (Locale, Auto, Rete o Swarm) e scrivi in linguaggio naturale cosa vuoi programmare.',
        },
        {
          step: 'Centro · Code Workspace',
          title: 'Vedi, modifica e salva il codice',
          desc: 'Tutto il codice generato viene estratto automaticamente qui in tempo reale con colori sintattici, modifica rapida, copia in 1 clic e salvataggio su file.',
        },
        {
          step: 'Destra · Rete SYNDICATE AI & Crediti',
          title: 'Condividi potenza e controlla il saldo',
          desc: 'Attiva o metti in pausa la Sharing Mode con un clic, controlla i tuoi Crediti SYND, guarda la potenza live totale della community e la classifica anonima.',
        },
      ],
      howEngineTitle: 'Cos’è Ollama e cos’è il Deep Loop?',
      howEngineBody:
        'Ollama è il motore gratuito che fa girare l’AI direttamente sul tuo computer (puoi installare il modello migliore per il tuo PC in Impostazioni → Generale). Il Deep Loop (Off / 2× Eco / 3× Max) fa fare all’AI una bozza rapida seguita da un controllo errori automatico prima di consegnarti il codice.',
      earnIntro:
        'Non servono carte di credito né soldi reali: ogni nuova macchina registrata per la prima volta riceve subito 20 SYND in regalo per partire e testare il sistema, e puoi guadagnare altri Crediti SYND aiutando la community in due modi:',
      earnMethod1Title: '1) Sharing Mode (Time-for-Compute) — Anche mentre non generi nulla',
      earnMethod1Body:
        'Quando il tuo computer è acceso ma fermo, premi "Attiva Sharing Mode" nel pannello a destra. Ogni 5 secondi il nodo invia un segnale anonimo e guadagni crediti al minuto in base alla potenza del tuo hardware (oltre al Tier Factor TF per i task eseguiti):',
      earnTierHeaders: {
        tier: 'Tier',
        hardware: 'Hardware Rilevato',
        rate: 'Sharing / Task (TF)',
      },
      earnTiers: [
        { tier: 'Tier S', hardware: 'RAM ≥ 64 GB o VRAM ≥ 24 GB', rate: '+3.00 SYND/min • TF 0.50/s' },
        { tier: 'Tier A', hardware: 'RAM ≥ 32 GB o VRAM ≥ 12 GB', rate: '+1.80 SYND/min • TF 0.30/s' },
        { tier: 'Tier B', hardware: 'RAM ≥ 16 GB', rate: '+0.60 SYND/min • TF 0.10/s' },
        { tier: 'Tier C', hardware: 'Configurazione base', rate: '+0.30 SYND/min • TF 0.05/s' },
      ],
      earnMethod2Title: '2) Esecuzione Task per Altri Nodi (Settlement Diretto P2P)',
      earnMethod2Body:
        'Mentre sei in Sharing Mode con Ollama acceso, se un altro sviluppatore invia un task compatibile con i tuoi modelli, il tuo PC lo elabora in background senza toccare la tua chat e incassa direttamente: Tier Factor (TF) × secondi (0.50 Tier S · 0.30 Tier A · 0.10 Tier B · 0.05 Tier C crediti/s).',
      earnPrivacyTitle: 'La Sharing Mode è sicura per i miei file?',
      earnPrivacyBody:
        'Sì: i worker eseguono solo prompt di codice isolati dentro Ollama e non hanno mai accesso ai tuoi file, cartelle, cronologia o identità.',
      spendIntro:
        'Puoi scegliere tu di volta in volta come generare il codice usando il selettore Routing sopra la chat:',
      spendModes: [
        {
          badge: '0 SYND',
          title: 'Locale',
          cost: 'Sempre gratis',
          desc: 'Usa esclusivamente il tuo computer tramite Ollama. Privacy assoluta, 0 crediti spesi.',
        },
        {
          badge: 'Smart',
          title: 'Auto',
          cost: '0 SYND se ce l’hai',
          desc: 'Usa il tuo PC se il modello scelto è installato in locale; altrimenti chiede aiuto alla Rete SYND.',
        },
        {
          badge: '1 Nodo',
          title: 'Rete',
          cost: 'Paga al secondo',
          desc: 'Invia il singolo task cifrato End-to-End a un nodo libero più potente del tuo.',
        },
        {
          badge: 'Fabbrica AI',
          title: 'Swarm (Catena di Montaggio)',
          cost: 'Micro-task paralleli',
          desc: 'Assegna un Hash al task, lo spezza in 2–5 micro-task paralleli su più nodi live (nessun nodo vede l’intero progetto) e ricompone la soluzione sul tuo PC.',
        },
      ],
      spendAssemblyTitle: 'Come funziona la Catena di Montaggio (Swarm) in 3 passi:',
      spendAssemblySteps: [
        '1. Capofficina Locale (0 SYND): assegna un Hash (es. #a1b2c3d4), definisce le interfacce comuni e divide il lavoro.',
        '2. Operai Cifrati E2E: ogni nodo remoto riceve solo il proprio pezzetto; se un nodo cade, viene riassegnato in automatico (e il nodo caduto prende 0 SYND).',
        '3. Ricomposizione Locale (0 SYND): i pezzi tornano ordinati e vengono assemblati in un’unica soluzione sul tuo PC.',
      ],
      spendCostTitle: 'Quanto si spende in pratica per un task remoto?',
      spendCostFormula:
        'Crediti = Tier Factor (TF) del worker che esegue × secondi (S: 0.50 · A: 0.30 · B: 0.10 · C: 0.05 SYND/s)',
      spendCostExample:
        'Esempio concreto: ogni nuova macchina riceve 20 SYND di benvenuto. Un task di 10s su nodo Tier B (TF 0.10) trasferisce +1.00 SYND diretti al nodo Tier B (10s su Tier S TF 0.50 = 5.00 SYND). Con 1 ora di Sharing Mode su Tier B guadagni ~36 SYND!',
      stepCounter: (current, total) => `Passo ${current} di ${total}`,
      prev: 'Indietro',
      next: 'Avanti',
      startCoding: 'Inizia a Programmare',
    },
    agent: {
      explorerTitle: 'Esplora Progetto',
      openProject: 'Apri Progetto',
      closeProject: 'Chiudi progetto e continua in Chat AI',
      closeProjectPendingConfirm:
        'Ci sono modifiche AI ancora in attesa. Chiudendo il progetto verranno scartate. Vuoi continuare?',
      refreshTree: 'Aggiorna albero file',
      filesLabel: 'file',
      linesLabel: 'righe',
      pendingBadge: 'in attesa',
      acceptAll: 'Accetta Tutto',
      undoBtn: 'Annulla',
      rollbackTooltip: 'Ripristina tutto all’ultimo checkpoint Git (/undo)',
      emptyExplorerTitle: 'Nessuna cartella aperta',
      emptyExplorerDesc:
        'Seleziona una cartella progetto per scansionare i file, creare checkpoint Git e far lavorare Syndicate AI direttamente sul codice.',
      ragChunksLabel: 'chunk',
      ragSemanticBadge: 'Semantico',
      ragBm25Badge: 'BM25',
      ragReindexTooltip: 'Re-indicizza RAG locale',
      ragIndexingLabel: 'Indicizzazione RAG...',
      ragInstallEmbedBtn: '+ nomic-embed-text',
      editorEmptyProjectTitle: 'Syndicate AI Agent Mode (Filesystem Sandbox)',
      editorEmptyProjectDesc:
        'Apri una cartella progetto a sinistra. L’AI analizzerà la struttura, chiederà conferma prima di modificare i file, mostrerà il Diff Monaco rosso/verde ed eseguirà test nel terminale.',
      editorSelectFileTitle: 'Seleziona un file dall’albero',
      editorSelectFileDesc: 'Clicca un file a sinistra per aprirlo nell’editor Monaco.',
      statusNewFile: 'Nuovo File',
      statusDeleted: 'Eliminato',
      statusPending: 'In Attesa',
      statusAccepted: 'Accettato',
      savedLabel: 'Salvato!',
      createFileBtn: 'Crea File',
      acceptChangeBtn: 'Accetta Modifica',
      rejectChangeBtn: 'Rifiuta',
      editManuallyBtn: 'Modifica Manualmente',
      saveFileBtn: 'Salva File',
      viewDiffBtn: 'Mostra Diff',
      openNativeDiffBtn: 'Apri diff VS Code',
      commitChangesBtn: 'Commit Git',
      fileMarkedDeleted: 'File contrassegnato per eliminazione dall’agente AI.',
      chatTitle: 'Agent Mode Chat',
      chatSubtitle: 'Pianificazione multi-step + Checkpoint Git',
      semiAutoLabel: 'Semi-Auto',
      fullAutoLabel: 'Full Auto',
      fullAutoWarning: 'Modalità Full Auto attiva: l’AI applica le modifiche senza chiedere conferma.',
      agentWelcomeTitle: 'Agente AI Autonomo su Progetto Locale',
      agentWelcomeBody:
        'Apri un progetto e chiedi una modifica (es. "Aggiungi autenticazione JWT a server.js"). Comandi rapidi: /read <file>, /run <cmd>, /undo, /commit "msg", /context.',
      youLabel: 'Tu',
      planBadge: 'Piano d’azione',
      proceedBtn: 'Proceed',
      cancelBtn: 'Annulla',
      executingPlan: 'Esecuzione modifiche & test in corso...',
      planDone: 'Piano completato — verifica il Diff Viewer',
      planCancelled: 'Piano annullato dall’utente',
      chatPlaceholderReady: 'Descrivi la modifica o usa /read, /run, /undo, /commit, /context...',
      chatPlaceholderNoProject: 'Apri prima un progetto a sinistra...',
      terminalTitle: 'Mini-Terminale Sandbox',
      terminalWhitelistNote: 'Whitelist: npm, cargo, python, pytest, node, git...',
      terminalEmpty: 'Nessun comando eseguito. Scrivi sotto es. `npm test` o lascia fare all’AI.',
      terminalDisabledPlaceholder: 'Apri un progetto prima...',
      refreshedBadge: 'Aggiornato',
      closeTabTooltip: 'Chiudi tab',
      terminalErrorsHeader: 'Errori rilevati (clicca per inviare all’Agent AI):',
      fixErrorWithAi: 'Risolvi con AI →',
      scratchpadSnippetsTitle: 'Snippet Chat Live',
      openProjectCta: 'Apri Cartella Progetto',
      scratchpadEmptyTitle: 'Chat libera o Progetto Locale — tutto in Agent Mode',
      scratchpadEmptyDesc:
        'Scrivi subito un prompt nella chat a destra per generare codice nel Monaco Editor (anche via Deep Loop & Swarm) oppure apri una cartella progetto per modifiche autonome con diff e checkpoint Git.',
      chatScratchpadModeBadge: 'Chat / Scratchpad',
      terminalTab: 'Terminale',
      networkTab: 'Rete SYND',
      headerShareOn: 'Condivisione Attiva',
      headerShareOff: 'Condividi GPU',
      attachFilesTooltip: 'Allega file o immagini (oppure trascina / incolla Ctrl+V)',
      thinkingPanelTitle: 'Syndicate AI Thinking & Ragionamento',
      dropToAttachHint: 'Rilascia file o immagini qui per allegarli',
      terminalExpandTooltip: 'Espandi Terminale Sandbox',
      terminalCollapseTooltip: 'Comprimi Terminale Sandbox',
      noVisionModelNote:
        'Nota: il modello locale attivo non supporta immagini (installa es. qwen3.5:4b / gemma4 / llava oppure usa Auto/Rete con un nodo vision).',
      inlineEditBtn: 'Modifica ⌘K',
      inlineEditPlaceholder: 'Descrivi la modifica mirata sul codice selezionato o file (Invio per applicare, Esc chiudi)...',
      inlineEditApply: 'Applica',
      inlineEditApplying: 'Modifica...',
      inlineEditScopeFile: 'File intero',
      inlineEditScopeLines: (start, end) => `Righe ${start}–${end}`,
    },
    debug: {
      title: 'Debug & Console Errori',
      subtitle: 'Log live di runtime, rete P2P, Ollama e terminale',
      shortcutHint: 'Cmd+Shift+D',
      headerTooltip: 'Apri Console Debug & Errori (Cmd+Shift+D)',
      filterAll: 'Tutti',
      filterError: 'Errori',
      filterWarn: 'Avvisi',
      filterInfo: 'Info',
      searchPlaceholder: 'Filtra per sorgente o messaggio...',
      copyReport: 'Copia Report',
      copied: 'Copiato!',
      clearLogs: 'Svuota',
      emptyState: 'Nessun evento registrato per il filtro selezionato.',
      askAiFix: 'Invia all’AI →',
      copyEntry: 'Copia',
      runtimeLabel: 'Stato Runtime',
    },
  },
  en: {
    splash: {
      taglineLine1: 'SYND: The Alliance They Can’t Control.',
      taglineLine2: 'One Machine is a Tool. The Syndicate is a Weapon.',
      initializing: 'Initializing anonymous local node...',
      updatedLabel: 'Updated',
    },
    header: {
      subtitle: 'Decentralized Vibe Coding',
      ollamaActive: 'Online',
      ollamaOffline: 'Ollama Offline',
      tutorialButton: 'Tutorial & Manifesto',
      tutorialTooltip: 'Beginner guide: Manifesto, SYND Credits, and how to run tasks',
      settings: 'Settings',
      bannerNotDetectedPrefix: 'Ollama not detected at',
      bannerNotDetectedMiddle: 'Install and start it, then run',
      bannerNotDetectedSuffix: 'to generate code locally.',
      downloadOllama: 'Download Ollama',
      retry: 'Retry',
      updateAvailable: 'Update available',
      updateAvailableVersion: (ver) => `Update v${ver}`,
      updatingNow: 'Updating...',
      updateTooltip: (local, remote) =>
        `New version on GitHub (${local} → ${remote}). Click to close, update, and relaunch Syndicate AI automatically.`,
      downloadUpdateTooltip: (local, remote) =>
        `New release available (${local} → ${remote}). Click to open GitHub Releases and download the latest installer.`,
      vibeModeBtn: 'Vibe Coding',
      agentModeBtn: 'Agent Mode',
      networkTabBtn: 'Network & Credits',
      networkTabTooltip: 'Open or close the dedicated Sharing Mode, SYND Credits, Live Power & Leaderboard view',
      tokenSpeedTooltip: 'Live generation speed (tokens per second) of the running model',
      backToIdeBtn: 'Back to IDE',
      donateBtn: 'Donate',
      donateTooltip: 'Support Syndicate AI & the community Data Center',
    },
    donate: {
      badge: '100% Open Source & Independent',
      title: 'Keep Syndicate AI Free & Independent',
      paragraph1:
        'Syndicate AI will always remain free, open-source, and free from tracking. But independence has a cost.',
      paragraph2:
        'Continuous development and maintaining the P2P infrastructure require time and real resources. In addition, we are building a small Data Center dedicated exclusively to the Syndicate network to guarantee maximum speed, resilience, and zero Big Tech dependencies.',
      paragraph3:
        "If you believe in a future where coding stays in developers' hands, please consider contributing.",
      listTitle: 'Every donation goes directly toward:',
      listItem1: 'Software development and maintenance.',
      listItem2: 'Hardware purchases for the community Data Center.',
      platformsTitle: 'Choose a platform to contribute',
      kofiDesc: 'Quick one-time or monthly support with 0% platform fee',
      bmcDesc: 'Buy us a coffee to support development and P2P servers',
      thanksDesc: 'Direct open-source ecosystem sponsorship',
      close: 'Close',
    },
    chat: {
      title: 'Vibe Coding Chat',
      subtitle: '100% local AI generation',
      clearTooltip: 'Clear conversation',
      modelLabel: 'Model:',
      localBadge: 'Local',
      networkBadge: (count) => `Net (${count})`,
      modelNodesCount: (count) => (count === 1 ? '1 node' : `${count} nodes`),
      modelRemoteShort: 'net',
      modelRemoteLabel: 'Net',
      routingLabel: 'Routing:',
      routingLocal: 'Local',
      routingAuto: 'Auto',
      routingNetwork: 'Net',
      routingSwarm: 'Swarm',
      routingTooltip:
        'Local = your machine only (0 SYND). Auto = local if installed, otherwise Net. Net = single remote node. Swarm = Assembly Line: assigns a Task Hash, splits into parallel micro-tasks across live workers with a shared contract and auto-failover, then reassembles locally.',
      routingReadyWorkers: (count) => `${count} workers ready`,
      remoteWorkerActive: (name, tier, tflops) =>
        `Node ${name} (Tier ${tier} • ${tflops.toFixed(2)} TFLOPS)`,
      networkCreditsSpent: (amount) => `-${amount} SYND • Network`,
      swarmCreditsSpent: (amount, count) => `-${amount} SYND • Swarm (${count} nodes)`,
      swarmParallelLabel: 'Live Parallel Swarm (Fan-Out):',
      proportionalSplitTitle: 'Compute & credit split:',
      welcomeMessage:
        'Hi! I am **Syndai**, your assistant for decentralized Vibe Coding.\n\nEvery new machine starts with **20 free SYND Credits** to test the network right away. Choose **Local** to run on your own Ollama (0 SYND), or **Auto / SYND Net** to route tasks across live Sharing Mode nodes, paying the executing worker directly (`Tier Factor (TF) × seconds`).',
      quickPromptsTitle: 'Quick prompts:',
      quickPrompts: [
        'Create a JS function to compute a factorial',
        'Write a React hook for debouncing a search input',
        'Create an Express endpoint with JSON validation in TypeScript',
        'Write a Rust function that reads a CSV file and sums a column',
      ],
      singleBlockSent: '1 code block sent to Code Viewer',
      multiBlocksSent: (count) => `${count} code blocks sent to Code Viewer`,
      modelTag: 'Model:',
      generatingWith: 'Generating with',
      inProgress: '...',
      placeholderReady: 'Describe what you want to build... (Enter to send)',
      placeholderNetworkReady:
        'Local Ollama offline: routing to SYND Network... (Enter to send)',
      placeholderOffline: 'Start Ollama or connect SYND Network workers...',
      shiftEnterHint: 'Shift+Enter for new line',
      generate: 'Generate',
      generating: 'Generating...',
      stop: 'Stop',
      deepLoopLabel: 'Verify (Audit):',
      deepLoopOff: 'Off',
      deepLoopEco: 'On',
      deepLoopMax: 'On',
      deepLoopTooltip:
        'Off = maximum speed & credit efficiency. On = adds an extra quality audit pass after generation.',
      phaseDraft: 'Fast draft...',
      phaseAudit: 'Micro-Audit...',
      phaseRefine: 'Surgical refine...',
      phasePlanning: 'Foreman: decomposing micro-tasks...',
      phaseSwarm: 'Parallel Swarm running...',
      phaseSynthesize: 'Reassembling final solution...',
      assemblyLineTitle: 'SYND Assembly Line (Micro-Tasks):',
      assemblyLocalTitle: 'Local Assembly Line (0 remote nodes • 0 SYND):',
      sharedContractLabel: 'Shared contract:',
      reassignedBadge: '↻ reassigned',
      microtasksAssembled: (count) => `${count} micro-tasks reassembled`,
      localReassemblyBadge: 'Local Reassembly',
      passLabel: (pass, max) => `Pass ${pass}/${max}`,
      earlyExitBadge: 'Early Exit ✓',
      refinedBadge: 'Refined',
      directBadge: 'Direct',
      zeroCreditsLocal: '0 SYND • Local',
      e2eBadge: 'E2E AES-256',
      e2eShortBadge: 'E2E',
      unexpectedError: 'Unexpected error while generating with Ollama.',
      syndFallbackNote:
        'Tip: pick a model with a Net badge (hosted by other online nodes), switch to Auto/Local mode, or verify that the worker node has enough RAM and Ollama ready for that model.',
    },
    codeViewer: {
      emptyTitle: 'Code Workspace',
      streamingBadge: 'Streaming',
      loadingFile: 'Loading file...',
      linesActive: (count) => `${count} lines • Syntax Highlighting active`,
      emptySubtitle: 'Generated code will appear here in real time',
      snippetLabel: (idx, lang) => `Snippet #${idx + 1} (${lang})`,
      preview: 'Preview',
      edit: 'Edit',
      copied: 'Copied!',
      copy: 'Copy',
      save: 'Save',
      saved: 'Saved!',
      saveError: 'Failed to save file.',
      readyTitle: 'Ready for Vibe Coding',
      readyDescription:
        'Send a prompt in the chat on the left. Code generated by your local Ollama model will be extracted here automatically with syntax highlighting.',
      readyPill: '100% local & private execution • Zero personal data sent',
    },
    network: {
      title: 'SYNDICATE AI Network & Credits',
      coordinatorOnline: 'Coordinator connected',
      coordinatorOffline: 'Coordinator offline',
      refreshTooltip: 'Refresh leaderboard and live compute power',
      creditsTitle: 'SYND Credits',
      creditsTimeForComputeLabel: 'Time-for-Compute',
      creditsFromPeersLabel: 'From Peers',
      creditsSpentLabel: 'Spent',
      sharingActive: 'Sharing Active',
      paused: 'Paused',
      ratePrefix: 'Time-for-Compute rate:',
      rateUnit: (rate, tier) => `+${rate.toFixed(2)} SYND / min (Tier ${tier})`,
      syncing: 'Syncing...',
      deactivateSharing: 'Stop Sharing Mode',
      activateSharing: 'Start Sharing Mode',
      lastHeartbeat: 'Last heartbeat:',
      nodeProfile: 'Anonymous Node Profile',
      detecting: 'Detecting...',
      integratedNa: 'Integrated / N/A',
      noDedicatedGpu: 'No dedicated GPU',
      onlineNodes: 'Online Nodes',
      sharingNodes: 'Sharing Now',
      livePowerTitle: 'SYNDICATE AI Live Compute Power',
      livePowerSubtitle: 'Real CPU benchmark + GPU-class calibration',
      livePowerEstLabel: 'Calibrated Power',
      cpuBenchmarkLabel: 'CPU Benchmark',
      nodeComputeLabel: 'Node Power',
      cpuCoresLabel: 'CPU Cores',
      ramTotalLabel: 'Live RAM',
      vramTotalLabel: 'GPU VRAM',
      activelySharingLabel: 'Actively sharing:',
      readyWorkersLabel: 'Ready workers',
      activeJobsLabel: 'Active remote jobs',
      workerReadyBadge: (count) => `Worker ready • ${count} models`,
      workerBusyBadge: (count) => `${count} running job(s)`,
      liveTasksTitle: 'Live Workers on Tasks',
      liveTasksEmpty: 'No remote worker is busy right now. Run a task in Net, Auto, or Swarm to track it live.',
      liveTasksYourTask: 'Your task',
      liveTasksPeerTask: 'Peer',
      liveTasksWaitingTokens: 'Warming model / awaiting tokens…',
      settlementsTitle: 'Live Tasks & Settlements',
      settlementsEmpty: 'No distributed tasks settled yet.',
      settlementEarned: 'Earned',
      settlementSpent: 'Spent',
      settlementNetwork: 'Network',
      verifiedIdentityBadge: 'Verified ECDSA identity',
      workerE2eBadge: 'E2E encrypted channel ready',
      gpuTrainBadge: 'GPU node ready for E2E LoRA/QLoRA fine-tuning',
      privacyTitle: 'Zero Personal Data',
      privacyBody:
        'Syndicate AI never collects or stores personal data, IPs, hostnames, or chat history. Local mode stays 100% on-device; Network/Swarm prompts are End-to-End encrypted (ECDH P-256 + AES-256-GCM) so the coordinator only relays ciphertext.',
      leaderboardTitle: 'Live Nodes Leaderboard',
      topCount: (count) => `${count} live`,
      noNodes: 'No live nodes active right now.',
      startServerHint: 'Start the coordination server to view the live leaderboard.',
      youSuffix: '(You)',
      statusSharing: 'Sharing active',
      statusOnline: 'Online',
      statusOffline: 'Offline',
      tierDescriptions: {
        S: 'RAM >= 64 GB or GPU VRAM >= 24 GB',
        A: 'RAM >= 32 GB or GPU VRAM >= 12 GB',
        B: 'RAM >= 16 GB',
        C: 'Base configuration',
      },
    },
    settings: {
      title: 'Node & AI Settings',
      subtitle: 'Configure language, resource sharing, SYND server, and Ollama',
      tabGeneral: 'General',
      tabProfile: 'Profile',
      tabTraining: 'LoRA Fine-Tuning',
      tabTutorial: 'Tutorial & Manifesto',
      sharingTitle: 'Resource Sharing (Sharing Mode)',
      sharingDesc: (rate, tier) =>
        `Enabled on every startup: your GPU, CPU and RAM may run remote tasks while sharing stays active. Earn ${rate.toFixed(2)} SYND Credits/min (Tier ${tier}); turn it off here until the next launch.`,
      privacyNoticeTitle: 'Privacy-by-Design Guarantee',
      privacyNoticeBody:
        'Use an anonymous alias: Syndicate AI never collects emails, IPs, device names, prompts, or code.',
      languageLabel: 'Interface Language',
      languageIt: 'Italiano',
      languageEn: 'English',
      themeLabel: 'Interface Theme',
      themeDark: 'Dark',
      themeBright: 'Bright',
      nodeNameLabel: 'Anonymous Node Alias',
      nodeNamePlaceholder: 'e.g. SYND-Alpha-01',
      serverUrlLabel: 'SYND Coordination Server URL',
      ollamaUrlLabel: 'Local Engine Endpoint (Ollama / vLLM)',
      engineApiKeyLabel: 'OpenAI / vLLM API Key (optional)',
      engineApiKeyPlaceholder: 'sk-... (leave empty for local Ollama)',
      defaultModelLabel: 'Default Model',
      tieringRulesTitle: 'MVP Tiering Rules:',
      tierS: 'Tier S: RAM >= 64GB or VRAM >= 24GB (+0.20/min)',
      tierA: 'Tier A: RAM >= 32GB or VRAM >= 12GB (+0.15/min)',
      tierB: 'Tier B: RAM >= 16GB (+0.10/min)',
      tierC: 'Tier C: Everything else (+0.05/min)',
      cancel: 'Cancel',
      save: 'Save Settings',
      saving: 'Saving...',
    },
    engineAdvisor: {
      title: 'SYND has analyzed your node.',
      subtitle: 'To get the most out of Vibe Coding, we recommend this engine:',
      allianceNote: 'This is the right engine for YOU.',
      bestMatchBadge: 'Best Match for your Hardware',
      proNodeBadge: 'Pro Node Detected',
      proPremiumTag: 'DeepSeek-V2 Premium Pick',
      sizeLabel: 'Size',
      installAndActivate: 'Install & Activate Engine',
      activateNow: 'Activate Engine',
      readyBadge: 'Ready • Active',
      downloadingBadge: 'Downloading',
      recommendedBadge: 'Recommended',
      cancelDownload: 'Cancel',
      libraryLink: 'Browse all available engines on Ollama Library',
      ollamaRequiredTitle: 'Ollama is required to run SYND Engines',
      ollamaRequiredDesc:
        'Install or start Ollama locally to download and activate SYND recommended AI engines.',
      downloadOllama: 'Download Ollama',
      retryCheck: 'Re-check',
      continueToApp: 'Enter Workspace',
    },
    tutorial: {
      badge: 'GUIDE & MANIFESTO',
      title: 'Welcome to Syndicate AI',
      subtitle: 'Everything you need to get started: our mission, SYND Credits, and how to generate code.',
      close: 'Close',
      tabManifesto: '1. Manifesto',
      tabHowItWorks: '2. How It Works',
      tabEarn: '3. Earn Credits',
      tabSpend: '4. Run Tasks',
      manifestoSlogan: '“One Machine is a Tool. The Syndicate is a Weapon.”',
      manifestoPitch:
        'Cursor and Copilot rent your intelligence to Big Tech, turning your proprietary code into their training data. SYND is the first Developers’ Syndicate: pool your hardware’s idle power with the community, run local and distributed AI with radical privacy, and turn every line into code that is truly yours.',
      manifestoCards: [
        {
          title: 'Code That Stays Truly Yours',
          desc: 'No monthly subscriptions, no proprietary cloud lock-in, no training on your source code: every generated line remains 100% under your ownership.',
        },
        {
          title: 'Radical Privacy (Zero Personal Data)',
          desc: 'No accounts, emails, names, or IP tracking. In Local mode nothing leaves your machine; on the Network, tasks are split into End-to-End encrypted micro-pieces.',
        },
        {
          title: 'Collective Syndicate Power',
          desc: 'Even an everyday laptop contributes: share idle compute when you step away and tap the combined horsepower of the developer community when you need it.',
        },
      ],
      howIntro:
        'Syndicate AI is built to be intuitive even if it is your first time running local AI. The workspace has three clear panels:',
      howPanels: [
        {
          step: 'Left · Chat & Controls',
          title: 'Describe what you want to build',
          desc: 'Pick an AI model (such as Qwen 2.5 Coder), choose a Routing mode (Local, Auto, Net, or Swarm), and write what you want to program in plain language.',
        },
        {
          step: 'Center · Code Workspace',
          title: 'Inspect, edit, and save code',
          desc: 'Every generated code block appears here in real time with syntax highlighting, live editing, one-click copy, and native file saving.',
        },
        {
          step: 'Right · SYNDICATE AI Network & Credits',
          title: 'Share compute & track your balance',
          desc: 'Toggle Sharing Mode in one click, monitor your SYND Credits balance, view live community compute power, and check the anonymous leaderboard.',
        },
      ],
      howEngineTitle: 'What are Ollama and Deep Loop?',
      howEngineBody:
        'Ollama is the free local engine that runs AI models directly on your computer (you can auto-install the best match for your hardware in Settings → General). Deep Loop (Off / 2× Eco / 3× Max) runs a fast draft followed by an automatic silent defect audit before delivering the final code.',
      earnIntro:
        'No credit cards or real money are involved: every first-time machine registration automatically receives 20 starter SYND Credits to test the network, and you earn more SYND simply by helping the community in two ways:',
      earnMethod1Title: '1) Sharing Mode (Time-for-Compute) — Passive earnings while idle',
      earnMethod1Body:
        'While your computer is idle, click "Activate Sharing Mode" on the right panel. Every 5 seconds your node sends an anonymous ping and earns SYND Credits per minute based on your hardware Tier (plus Task Tier Factor TF when serving jobs):',
      earnTierHeaders: {
        tier: 'Tier',
        hardware: 'Detected Hardware',
        rate: 'Sharing / Task (TF)',
      },
      earnTiers: [
        { tier: 'Tier S', hardware: 'RAM ≥ 64 GB or VRAM ≥ 24 GB', rate: '+3.00 SYND/min • TF 0.50/s' },
        { tier: 'Tier A', hardware: 'RAM ≥ 32 GB or VRAM ≥ 12 GB', rate: '+1.80 SYND/min • TF 0.30/s' },
        { tier: 'Tier B', hardware: 'RAM ≥ 16 GB', rate: '+0.60 SYND/min • TF 0.10/s' },
        { tier: 'Tier C', hardware: 'Base configuration', rate: '+0.30 SYND/min • TF 0.05/s' },
      ],
      earnMethod2Title: '2) Executing Tasks for Other Nodes (Direct P2P Settlement)',
      earnMethod2Body:
        'When Sharing Mode and Ollama are active, if another developer sends a task matching one of your models, your node processes it cleanly in the background and receives directly: Tier Factor (TF) × seconds (0.50 Tier S · 0.30 Tier A · 0.10 Tier B · 0.05 Tier C credits/s).',
      earnPrivacyTitle: 'Is Sharing Mode safe for my personal files?',
      earnPrivacyBody:
        'Yes: workers only run isolated coding prompts inside Ollama and never access your files, folders, browser history, or identity.',
      spendIntro:
        'You control where every prompt runs using the Routing selector right above the chat:',
      spendModes: [
        {
          badge: '0 SYND',
          title: 'Local',
          cost: 'Always free',
          desc: 'Runs strictly on your own Ollama instance. Total privacy, zero SYND spent.',
        },
        {
          badge: 'Smart',
          title: 'Auto',
          cost: '0 SYND if installed',
          desc: 'Uses your own machine if the model is installed locally; otherwise routes to the SYND Network.',
        },
        {
          badge: '1 Node',
          title: 'Net',
          cost: 'Pay per second',
          desc: 'Sends a single End-to-End encrypted task to an available remote node stronger than yours.',
        },
        {
          badge: 'AI Factory',
          title: 'Swarm (Assembly Line)',
          cost: 'Parallel micro-tasks',
          desc: 'Assigns a Task Hash, splits the job into 2–5 parallel micro-tasks across live nodes (no worker sees the full project), and reassembles everything locally.',
        },
      ],
      spendAssemblyTitle: 'How the Assembly Line (Swarm) works in 3 steps:',
      spendAssemblySteps: [
        '1. Local Foreman (0 SYND): assigns a Task Hash (e.g. #a1b2c3d4), defines shared interfaces, and splits the task.',
        '2. E2E Encrypted Workers: each remote node only sees its isolated piece; if a worker drops, it auto-reassigns (and the dropped node earns 0 SYND).',
        '3. Local Reassembly (0 SYND): completed pieces return in order and are stitched together on your own machine.',
      ],
      spendCostTitle: 'How much does a remote task cost in practice?',
      spendCostFormula:
        'Credits = Executing worker Tier Factor (TF) × seconds (S: 0.50 · A: 0.30 · B: 0.10 · C: 0.05 SYND/s)',
      spendCostExample:
        'Real example: every new machine starts with 20 free SYND Credits. A 10s task on a Tier B worker (TF 0.10) transfers +1.00 SYND directly to the Tier B owner (10s on Tier S TF 0.50 = 5.00 SYND). 1 hour of Tier B Sharing Mode earns ~36 SYND!',
      stepCounter: (current, total) => `Step ${current} of ${total}`,
      prev: 'Previous',
      next: 'Next',
      startCoding: 'Start Coding',
    },
    agent: {
      explorerTitle: 'Project Explorer',
      openProject: 'Open Project',
      closeProject: 'Close project and continue in AI Chat',
      closeProjectPendingConfirm:
        'AI changes are still pending. Closing the project will discard them. Continue?',
      refreshTree: 'Refresh project tree',
      filesLabel: 'files',
      linesLabel: 'lines',
      pendingBadge: 'pending',
      acceptAll: 'Accept All Changes',
      undoBtn: 'Undo',
      rollbackTooltip: 'Roll back all AI changes to the last Git checkpoint (/undo)',
      emptyExplorerTitle: 'No project folder opened',
      emptyExplorerDesc:
        'Select a project folder to inspect files, create automatic Git checkpoints, and let Syndicate AI edit code & run tests safely.',
      ragChunksLabel: 'chunks',
      ragSemanticBadge: 'Semantic',
      ragBm25Badge: 'BM25',
      ragReindexTooltip: 'Re-index local RAG',
      ragIndexingLabel: 'Indexing RAG...',
      ragInstallEmbedBtn: '+ nomic-embed-text',
      editorEmptyProjectTitle: 'Syndicate AI Agent Mode (Sandboxed Filesystem)',
      editorEmptyProjectDesc:
        'Open a project folder on the left. The AI will inspect the codebase, ask confirmation before editing files, show live Monaco red/green diffs, and run tests in the terminal.',
      editorSelectFileTitle: 'Select a file from the explorer',
      editorSelectFileDesc: 'Click any file on the left to open it in Monaco Editor.',
      statusNewFile: 'New File',
      statusDeleted: 'Deleted',
      statusPending: 'Pending Approval',
      statusAccepted: 'Accepted',
      savedLabel: 'Saved!',
      createFileBtn: 'Create File',
      acceptChangeBtn: 'Accept Change',
      rejectChangeBtn: 'Reject Change',
      editManuallyBtn: 'Edit Manually',
      saveFileBtn: 'Save File',
      viewDiffBtn: 'View Diff',
      openNativeDiffBtn: 'Open VS Code diff',
      commitChangesBtn: 'Commit Changes',
      fileMarkedDeleted: 'File marked for deletion by AI agent.',
      chatTitle: 'Agent Mode Chat',
      chatSubtitle: 'Multi-step reasoning + Git checkpoints',
      semiAutoLabel: 'Semi-Auto',
      fullAutoLabel: 'Full Auto',
      fullAutoWarning: 'Full Auto enabled: AI applies file edits without confirmation prompts.',
      agentWelcomeTitle: 'Autonomous Local Project Agent',
      agentWelcomeBody:
        'Open a project folder and ask for changes (e.g. "Add JWT auth to server.js"). Slash commands: /read <file>, /run <cmd>, /undo, /commit "msg", /context.',
      youLabel: 'You',
      planBadge: 'Action Plan',
      proceedBtn: 'Proceed',
      cancelBtn: 'Cancel',
      executingPlan: 'Executing edits & running checks...',
      planDone: 'Plan completed — inspect changes in Diff Viewer',
      planCancelled: 'Plan cancelled by user',
      chatPlaceholderReady: 'Ask for edits or use /read, /run, /undo, /commit, /context...',
      chatPlaceholderNoProject: 'Open a project folder first...',
      terminalTitle: 'Sandboxed Mini-Terminal',
      terminalWhitelistNote: 'Whitelist: npm, cargo, python, pytest, node, git...',
      terminalEmpty: 'No commands executed yet. Run e.g. `npm test` below or let the AI run tests.',
      terminalDisabledPlaceholder: 'Open a project first...',
      refreshedBadge: 'Refreshed',
      closeTabTooltip: 'Close tab',
      terminalErrorsHeader: 'Detected errors (click to send to AI Agent):',
      fixErrorWithAi: 'Fix with AI →',
      scratchpadSnippetsTitle: 'Live Chat Snippets',
      openProjectCta: 'Open Project Folder',
      scratchpadEmptyTitle: 'Quick Chat or Local Project — Unified Agent Mode',
      scratchpadEmptyDesc:
        'Start typing a prompt in the chat on the right to stream code into Monaco (including Deep Loop & Swarm), or open a project folder for autonomous filesystem edits, diffs, and Git checkpoints.',
      chatScratchpadModeBadge: 'Chat / Scratchpad',
      terminalTab: 'Terminal',
      networkTab: 'SYND Network',
      headerShareOn: 'Sharing ON',
      headerShareOff: 'Share GPU',
      attachFilesTooltip: 'Attach files or images (or drag & drop / Ctrl+V paste)',
      thinkingPanelTitle: 'Syndicate AI Thinking & Reasoning',
      dropToAttachHint: 'Drop files or images here to attach',
      terminalExpandTooltip: 'Expand Sandboxed Terminal',
      terminalCollapseTooltip: 'Collapse Sandboxed Terminal',
      noVisionModelNote:
        'Note: the active local model is text-only (pull a vision model like qwen3.5:4b / gemma4 / llava or use Auto/Net with a vision peer).',
      inlineEditBtn: 'Edit ⌘K',
      inlineEditPlaceholder: 'Describe targeted edit for selection or full file (Enter to apply, Esc to close)...',
      inlineEditApply: 'Apply',
      inlineEditApplying: 'Editing...',
      inlineEditScopeFile: 'Full file',
      inlineEditScopeLines: (start, end) => `Lines ${start}–${end}`,
    },
    debug: {
      title: 'Debug & Error Console',
      subtitle: 'Live runtime, P2P network, Ollama & terminal diagnostics',
      shortcutHint: 'Cmd+Shift+D',
      headerTooltip: 'Open Debug & Error Console (Cmd+Shift+D)',
      filterAll: 'All',
      filterError: 'Errors',
      filterWarn: 'Warnings',
      filterInfo: 'Info',
      searchPlaceholder: 'Filter by source or message...',
      copyReport: 'Copy Report',
      copied: 'Copied!',
      clearLogs: 'Clear',
      emptyState: 'No diagnostic events recorded for the active filter.',
      askAiFix: 'Ask AI to Fix →',
      copyEntry: 'Copy',
      runtimeLabel: 'Runtime State',
    },
  },
};
