import { Language, NodeTier } from '../types';

export interface TranslationDict {
  splash: {
    taglineLine1: string;
    taglineLine2: string;
    initializing: string;
  };
  header: {
    subtitle: string;
    ollamaActive: string;
    ollamaOffline: string;
    settings: string;
    bannerNotDetectedPrefix: string;
    bannerNotDetectedMiddle: string;
    bannerNotDetectedSuffix: string;
    downloadOllama: string;
    retry: string;
  };
  chat: {
    title: string;
    subtitle: string;
    clearTooltip: string;
    modelLabel: string;
    localBadge: string;
    networkBadge: (count: number) => string;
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
    settlementsTitle: string;
    settlementsEmpty: string;
    settlementEarned: string;
    settlementSpent: string;
    settlementNetwork: string;
    verifiedIdentityBadge: string;
    workerE2eBadge: string;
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
    sharingTitle: string;
    sharingDesc: (rate: number, tier: NodeTier) => string;
    privacyNoticeTitle: string;
    privacyNoticeBody: string;
    languageLabel: string;
    languageIt: string;
    languageEn: string;
    nodeNameLabel: string;
    nodeNamePlaceholder: string;
    serverUrlLabel: string;
    ollamaUrlLabel: string;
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
}

export const TRANSLATIONS: Record<Language, TranslationDict> = {
  it: {
    splash: {
      taglineLine1: 'SYND: The Alliance They Can’t Control.',
      taglineLine2: 'One Machine is a Tool. The Syndicate is a Weapon.',
      initializing: 'Inizializzazione nodo locale anonimo...',
    },
    header: {
      subtitle: 'Vibe Coding Decentralizzato',
      ollamaActive: 'Attivo',
      ollamaOffline: 'Ollama Offline',
      settings: 'Impostazioni',
      bannerNotDetectedPrefix: 'Ollama non rilevato su',
      bannerNotDetectedMiddle: 'Installalo e avvialo, poi esegui',
      bannerNotDetectedSuffix: 'per generare codice in locale.',
      downloadOllama: 'Scarica Ollama',
      retry: 'Riprova',
    },
    chat: {
      title: 'Vibe Coding Chat',
      subtitle: 'Generazione AI 100% locale',
      clearTooltip: 'Pulisci conversazione',
      modelLabel: 'Modello:',
      localBadge: 'Locale',
      networkBadge: (count) => `Rete (${count})`,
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
        'Ciao! Sono **Synd AI**, il tuo assistente per il Vibe Coding decentralizzato.\n\nScegli **Locale** per generare sul tuo Ollama (0 SYND), oppure **Auto / Rete SYND** per instradare i task sui nodi live in Sharing Mode pagando Crediti SYND in proporzione alla potenza usata da ciascun nodo (`TFLOPS × secondi`).',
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
      deepLoopLabel: 'Deep Loop:',
      deepLoopOff: 'Off',
      deepLoopEco: '2× Eco',
      deepLoopMax: '3× Max',
      deepLoopTooltip:
        'Bozza → Micro-Audit silenzioso (max 220 token) → Rifinitura solo se necessario (Early-Exit PASS_OK = 0 sprechi)',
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
        "Nota SYND: nella versione completa del protocollo, se il modello non è disponibile in locale, la richiesta viene instradata verso i nodi Tier S/A della rete SYND.",
    },
    codeViewer: {
      emptyTitle: 'Code Workspace',
      streamingBadge: 'Streaming',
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
      title: 'Rete SYND & Crediti',
      coordinatorOnline: 'Coordinatore connesso',
      coordinatorOffline: 'Coordinatore offline',
      refreshTooltip: 'Aggiorna classifica e potenza live',
      creditsTitle: 'Crediti SYND',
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
      livePowerTitle: 'Potenza Live SYND',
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
      settlementsTitle: 'Task & Accrediti Live',
      settlementsEmpty: 'Nessun task distribuito completato finora.',
      settlementEarned: 'Ricevuti',
      settlementSpent: 'Usati',
      settlementNetwork: 'Rete',
      verifiedIdentityBadge: 'Identità ECDSA verificata',
      workerE2eBadge: 'Canale E2E cifrato attivo',
      privacyTitle: 'Zero Dati Personali',
      privacyBody:
        'SYND AI non legge né registra dati personali, IP, hostname o cronologia. In modalità Locale i prompt restano sul tuo PC; in Rete/Swarm sono cifrati End-to-End (ECDH P-256 + AES-256-GCM) tra te e il worker: il coordinatore vede solo ciphertext.',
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
      sharingTitle: 'Condivisione Risorse (Sharing Mode)',
      sharingDesc: (rate, tier) =>
        `Invia heartbeat ogni 5s e accumula ${rate.toFixed(2)} Crediti SYND/min (Tier ${tier})`,
      privacyNoticeTitle: 'Garanzia Privacy-by-Design',
      privacyNoticeBody:
        'Usa un alias anonimo: SYND AI non raccoglie email, IP, nome dispositivo, prompt o codice.',
      languageLabel: 'Lingua Interfaccia',
      languageIt: 'Italiano',
      languageEn: 'English',
      nodeNameLabel: 'Alias Anonimo Nodo',
      nodeNamePlaceholder: 'Es. SYND-Alpha-01',
      serverUrlLabel: 'URL Server di Coordinamento SYND',
      ollamaUrlLabel: 'Endpoint Ollama Locale',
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
  },
  en: {
    splash: {
      taglineLine1: 'SYND: The Alliance They Can’t Control.',
      taglineLine2: 'One Machine is a Tool. The Syndicate is a Weapon.',
      initializing: 'Initializing anonymous local node...',
    },
    header: {
      subtitle: 'Decentralized Vibe Coding',
      ollamaActive: 'Online',
      ollamaOffline: 'Ollama Offline',
      settings: 'Settings',
      bannerNotDetectedPrefix: 'Ollama not detected at',
      bannerNotDetectedMiddle: 'Install and start it, then run',
      bannerNotDetectedSuffix: 'to generate code locally.',
      downloadOllama: 'Download Ollama',
      retry: 'Retry',
    },
    chat: {
      title: 'Vibe Coding Chat',
      subtitle: '100% local AI generation',
      clearTooltip: 'Clear conversation',
      modelLabel: 'Model:',
      localBadge: 'Local',
      networkBadge: (count) => `Net (${count})`,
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
        'Hi! I am **Synd AI**, your assistant for decentralized Vibe Coding.\n\nChoose **Local** to run on your own Ollama (0 SYND), or **Auto / SYND Net** to route tasks across live Sharing Mode nodes, settling SYND Credits in proportion to each node’s compute power (`TFLOPS × seconds`).',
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
      deepLoopLabel: 'Deep Loop:',
      deepLoopOff: 'Off',
      deepLoopEco: '2× Eco',
      deepLoopMax: '3× Max',
      deepLoopTooltip:
        'Draft → Silent Micro-Audit (max 220 tokens) → Refine only if defects are found (Early-Exit PASS_OK = zero waste)',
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
        'SYND Note: in the full protocol release, if a model is missing locally, the task will be routed to Tier S/A nodes on the SYND network.',
    },
    codeViewer: {
      emptyTitle: 'Code Workspace',
      streamingBadge: 'Streaming',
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
      title: 'SYND Network & Credits',
      coordinatorOnline: 'Coordinator connected',
      coordinatorOffline: 'Coordinator offline',
      refreshTooltip: 'Refresh leaderboard and live compute power',
      creditsTitle: 'SYND Credits',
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
      livePowerTitle: 'SYND Live Compute Power',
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
      settlementsTitle: 'Live Tasks & Settlements',
      settlementsEmpty: 'No distributed tasks settled yet.',
      settlementEarned: 'Earned',
      settlementSpent: 'Spent',
      settlementNetwork: 'Network',
      verifiedIdentityBadge: 'Verified ECDSA identity',
      workerE2eBadge: 'E2E encrypted channel ready',
      privacyTitle: 'Zero Personal Data',
      privacyBody:
        'SYND AI never collects or stores personal data, IPs, hostnames, or chat history. Local mode stays 100% on-device; Network/Swarm prompts are End-to-End encrypted (ECDH P-256 + AES-256-GCM) so the coordinator only relays ciphertext.',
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
      sharingTitle: 'Resource Sharing (Sharing Mode)',
      sharingDesc: (rate, tier) =>
        `Sends a heartbeat every 5s to earn ${rate.toFixed(2)} SYND Credits/min (Tier ${tier})`,
      privacyNoticeTitle: 'Privacy-by-Design Guarantee',
      privacyNoticeBody:
        'Use an anonymous alias: SYND AI never collects emails, IPs, device names, prompts, or code.',
      languageLabel: 'Interface Language',
      languageIt: 'Italiano',
      languageEn: 'English',
      nodeNameLabel: 'Anonymous Node Alias',
      nodeNamePlaceholder: 'e.g. SYND-Alpha-01',
      serverUrlLabel: 'SYND Coordination Server URL',
      ollamaUrlLabel: 'Local Ollama Endpoint',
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
  },
};
