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
        'Ciao! Sono **Syndai**, il tuo assistente per il Vibe Coding decentralizzato.\n\nOgni nuova macchina riceve **2 SYND di benvenuto** per testare subito la rete. Scegli **Locale** per generare sul tuo Ollama (0 SYND), oppure **Auto / Rete SYND** per instradare i task sui nodi live pagando direttamente al nodo che esegue il lavoro (`Tier Factor (TF) × secondi`).',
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
        'Suggerimento: scegli un modello con badge Rete (ospitato da altri nodi online), passa a modalità Auto/Locale, oppure verifica che il nodo worker abbia RAM/Ollama pronti per quel modello.',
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
      title: 'Rete SYNDICATE AI & Crediti',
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
      settlementsTitle: 'Task & Accrediti Live',
      settlementsEmpty: 'Nessun task distribuito completato finora.',
      settlementEarned: 'Ricevuti',
      settlementSpent: 'Usati',
      settlementNetwork: 'Rete',
      verifiedIdentityBadge: 'Identità ECDSA verificata',
      workerE2eBadge: 'Canale E2E cifrato attivo',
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
      sharingTitle: 'Condivisione Risorse (Sharing Mode)',
      sharingDesc: (rate, tier) =>
        `Invia heartbeat ogni 5s e accumula ${rate.toFixed(2)} Crediti SYND/min (Tier ${tier})`,
      privacyNoticeTitle: 'Garanzia Privacy-by-Design',
      privacyNoticeBody:
        'Usa un alias anonimo: Syndicate AI non raccoglie email, IP, nome dispositivo, prompt o codice.',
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
        'Non servono carte di credito né soldi reali: ogni nuova macchina registrata per la prima volta riceve subito 2 SYND in regalo per partire e testare il sistema, e puoi guadagnare altri Crediti SYND aiutando la community in due modi:',
      earnMethod1Title: '1) Sharing Mode (Time-for-Compute) — Anche mentre non generi nulla',
      earnMethod1Body:
        'Quando il tuo computer è acceso ma fermo, premi "Attiva Sharing Mode" nel pannello a destra. Ogni 5 secondi il nodo invia un segnale anonimo e guadagni crediti al minuto in base alla potenza del tuo hardware (oltre al Tier Factor TF per i task eseguiti):',
      earnTierHeaders: {
        tier: 'Tier',
        hardware: 'Hardware Rilevato',
        rate: 'Sharing / Task (TF)',
      },
      earnTiers: [
        { tier: 'Tier S', hardware: 'RAM ≥ 64 GB o VRAM ≥ 24 GB', rate: '+0.20 SYND/min • TF 0.20/s' },
        { tier: 'Tier A', hardware: 'RAM ≥ 32 GB o VRAM ≥ 12 GB', rate: '+0.15 SYND/min • TF 0.15/s' },
        { tier: 'Tier B', hardware: 'RAM ≥ 16 GB', rate: '+0.10 SYND/min • TF 0.10/s' },
        { tier: 'Tier C', hardware: 'Configurazione base', rate: '+0.05 SYND/min • TF 0.05/s' },
      ],
      earnMethod2Title: '2) Esecuzione Task per Altri Nodi (Settlement Diretto P2P)',
      earnMethod2Body:
        'Mentre sei in Sharing Mode con Ollama acceso, se un altro sviluppatore invia un task compatibile con i tuoi modelli, il tuo PC lo elabora in background senza toccare la tua chat e incassa direttamente: Tier Factor (TF) × secondi (0.20 Tier S · 0.15 Tier A · 0.10 Tier B · 0.05 Tier C).',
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
        'Costo = Tier Factor (TF) del worker che esegue × secondi (S: 0.20 · A: 0.15 · B: 0.10 · C: 0.05 SYND/s)',
      spendCostExample:
        'Esempio concreto: ogni nuova macchina riceve 2 SYND in regalo per iniziare. Se un tuo task viene eseguito da un nodo Tier S (TF 0.20) per 10 secondi, paghi 2.00 SYND (0.20 × 10s), accreditati direttamente al proprietario del nodo Tier S. Su un nodo Tier C (TF 0.05), 10 secondi costano 0.50 SYND.',
      stepCounter: (current, total) => `Passo ${current} di ${total}`,
      prev: 'Indietro',
      next: 'Avanti',
      startCoding: 'Inizia a Programmare',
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
        'Hi! I am **Syndai**, your assistant for decentralized Vibe Coding.\n\nEvery new machine starts with **2 free SYND Credits** to test the network right away. Choose **Local** to run on your own Ollama (0 SYND), or **Auto / SYND Net** to route tasks across live Sharing Mode nodes, paying the executing worker directly (`Tier Factor (TF) × seconds`).',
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
        'Tip: pick a model with a Net badge (hosted by other online nodes), switch to Auto/Local mode, or verify that the worker node has enough RAM and Ollama ready for that model.',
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
      title: 'SYNDICATE AI Network & Credits',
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
      settlementsTitle: 'Live Tasks & Settlements',
      settlementsEmpty: 'No distributed tasks settled yet.',
      settlementEarned: 'Earned',
      settlementSpent: 'Spent',
      settlementNetwork: 'Network',
      verifiedIdentityBadge: 'Verified ECDSA identity',
      workerE2eBadge: 'E2E encrypted channel ready',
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
      sharingTitle: 'Resource Sharing (Sharing Mode)',
      sharingDesc: (rate, tier) =>
        `Sends a heartbeat every 5s to earn ${rate.toFixed(2)} SYND Credits/min (Tier ${tier})`,
      privacyNoticeTitle: 'Privacy-by-Design Guarantee',
      privacyNoticeBody:
        'Use an anonymous alias: Syndicate AI never collects emails, IPs, device names, prompts, or code.',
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
        'No credit cards or real money are involved: every first-time machine registration automatically receives 2 starter SYND Credits to test the network, and you earn more SYND simply by helping the community in two ways:',
      earnMethod1Title: '1) Sharing Mode (Time-for-Compute) — Passive earnings while idle',
      earnMethod1Body:
        'While your computer is idle, click "Activate Sharing Mode" on the right panel. Every 5 seconds your node sends an anonymous ping and earns SYND Credits per minute based on your hardware Tier (plus Task Tier Factor TF when serving jobs):',
      earnTierHeaders: {
        tier: 'Tier',
        hardware: 'Detected Hardware',
        rate: 'Sharing / Task (TF)',
      },
      earnTiers: [
        { tier: 'Tier S', hardware: 'RAM ≥ 64 GB or VRAM ≥ 24 GB', rate: '+0.20 SYND/min • TF 0.20/s' },
        { tier: 'Tier A', hardware: 'RAM ≥ 32 GB or VRAM ≥ 12 GB', rate: '+0.15 SYND/min • TF 0.15/s' },
        { tier: 'Tier B', hardware: 'RAM ≥ 16 GB', rate: '+0.10 SYND/min • TF 0.10/s' },
        { tier: 'Tier C', hardware: 'Base configuration', rate: '+0.05 SYND/min • TF 0.05/s' },
      ],
      earnMethod2Title: '2) Executing Tasks for Other Nodes (Direct P2P Settlement)',
      earnMethod2Body:
        'When Sharing Mode and Ollama are active, if another developer sends a task matching one of your models, your node processes it cleanly in the background and receives directly: Tier Factor (TF) × seconds (0.20 Tier S · 0.15 Tier A · 0.10 Tier B · 0.05 Tier C).',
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
        'Cost = Executing worker Tier Factor (TF) × seconds (S: 0.20 · A: 0.15 · B: 0.10 · C: 0.05 SYND/s)',
      spendCostExample:
        'Real example: every new machine starts with 2 free SYND Credits. If your task runs on a Tier S node (TF 0.20) for 10 seconds, you pay 2.00 SYND (0.20 × 10s), transferred directly to that Tier S node owner. On a Tier C node (TF 0.05), 10 seconds cost 0.50 SYND.',
      stepCounter: (current, total) => `Step ${current} of ${total}`,
      prev: 'Previous',
      next: 'Next',
      startCoding: 'Start Coding',
    },
  },
  tr: {
    splash: {
      taglineLine1: 'SYND: Kontrol edemedikleri ittifak.',
      taglineLine2: 'Bir makine araçtır. Sendika ise silahtır.',
      initializing: 'Anonim yerel düğüm başlatılıyor…',
      updatedLabel: 'Güncellendi',
    },
    header: {
      subtitle: 'Merkeziyetsiz Vibe Coding',
      ollamaActive: 'Çevrimiçi',
      ollamaOffline: 'Ollama çevrimdışı',
      tutorialButton: 'Rehber ve manifesto',
      tutorialTooltip: 'Başlangıç rehberi: Manifesto, SYND kredileri ve görev çalıştırma',
      settings: 'Ayarlar',
      bannerNotDetectedPrefix: 'Ollama şu adreste bulunamadı:',
      bannerNotDetectedMiddle: 'Kurup başlatın, ardından şu komutu çalıştırın:',
      bannerNotDetectedSuffix: 'Böylece yerel olarak kod üretebilirsiniz.',
      downloadOllama: 'Ollama’yı indir',
      retry: 'Yeniden dene',
      updateAvailable: 'Güncelleme var',
      updateAvailableVersion: (ver) => `v${ver} sürümüne güncelle`,
      updatingNow: 'Güncelleniyor…',
      updateTooltip: (local, remote) =>
        `GitHub’da yeni sürüm var (${local} → ${remote}). Syndicate AI’yı kapatıp güncellemek ve otomatik olarak yeniden başlatmak için tıklayın.`,
    },
    chat: {
      title: 'Vibe Coding sohbeti',
      subtitle: '%100 yerel yapay zekâ üretimi',
      clearTooltip: 'Sohbeti temizle',
      modelLabel: 'Model:',
      localBadge: 'Yerel',
      networkBadge: (count) => `Ağ (${count})`,
      modelNodesCount: (count) => (count === 1 ? '1 düğüm' : `${count} düğüm`),
      modelRemoteShort: 'ağ',
      modelRemoteLabel: 'Ağ',
      routingLabel: 'Yönlendirme:',
      routingLocal: 'Yerel',
      routingAuto: 'Otomatik',
      routingNetwork: 'Ağ',
      routingSwarm: 'Sürü',
      routingTooltip:
        'Yerel: Yalnızca kendi makineniz (0 SYND). Otomatik: Model kuruluysa yerel, değilse ağ üzerinden çalışır. Ağ: Tek uzak düğüm. Sürü: Göreve bir özet kimliği atar, ortak bir sözleşmeye göre görevi etkin düğümlerde paralel alt görevlere böler, bağlantı kesilirse görevi yeniden atar ve sonuçları yerelde birleştirir.',
      routingReadyWorkers: (count) => `${count} çalışan hazır`,
      remoteWorkerActive: (name, tier, tflops) =>
        `${name} düğümü (${tier} seviyesi • ${tflops.toFixed(2)} TFLOPS)`,
      networkCreditsSpent: (amount) => `-${amount} SYND • Ağ`,
      swarmCreditsSpent: (amount, count) => `-${amount} SYND • Sürü (${count} düğüm)`,
      swarmParallelLabel: 'Canlı paralel sürü (dağıtım):',
      proportionalSplitTitle: 'İşlem gücü ve kredi dağılımı:',
      welcomeMessage:
        'Merhaba! Ben merkeziyetsiz Vibe Coding asistanınız **Syndai**.\n\nHer yeni makine ağı hemen denemek için **2 ücretsiz SYND kredisi** alır. Kendi Ollama kurulumunuzda çalışmak için **Yerel** (0 SYND) seçeneğini kullanın. Görevleri paylaşım yapan etkin düğümlere yönlendirmek için **Otomatik / SYND Ağı** seçeneğini kullanın. Ödeme doğrudan görevi çalıştıran düğüme yapılır: seviye katsayısı (TF) × saniye.',
      quickPromptsTitle: 'Hazır istemler:',
      quickPrompts: [
        'Faktöriyel hesaplayan bir JavaScript işlevi oluştur',
        'Arama alanında gecikmeli tetikleme yapan bir React hook’u yaz',
        'TypeScript ile JSON doğrulaması yapan bir Express uç noktası oluştur',
        'CSV dosyasını okuyup bir sütunu toplayan bir Rust işlevi yaz',
      ],
      singleBlockSent: 'Kod Görüntüleyici’ye 1 kod bloğu gönderildi',
      multiBlocksSent: (count) => `Kod Görüntüleyici’ye ${count} kod bloğu gönderildi`,
      modelTag: 'Model:',
      generatingWith: 'Kullanılan model:',
      inProgress: '…',
      placeholderReady: 'Ne oluşturmak istediğinizi açıklayın… (Göndermek için Enter)',
      placeholderNetworkReady:
        'Yerel Ollama çevrimdışı. SYND ağına yönlendiriliyor… (Göndermek için Enter)',
      placeholderOffline: 'Ollama’yı başlatın veya SYND ağındaki çalışanlara bağlanın…',
      shiftEnterHint: 'Yeni satır için Shift+Enter',
      generate: 'Üret',
      generating: 'Üretiliyor…',
      stop: 'Durdur',
      deepLoopLabel: 'Derin döngü:',
      deepLoopOff: 'Kapalı',
      deepLoopEco: '2× Ekonomik',
      deepLoopMax: '3× En yüksek',
      deepLoopTooltip:
        'Taslak → Sessiz kısa denetim (en fazla 220 token) → Yalnızca hata bulunursa düzeltme (PASS_OK ile erken çıkış)',
      phaseDraft: 'Hızlı taslak hazırlanıyor…',
      phaseAudit: 'Kısa denetim yapılıyor…',
      phaseRefine: 'Nokta düzeltmeleri yapılıyor…',
      phasePlanning: 'Görev yöneticisi alt görevleri ayırıyor…',
      phaseSwarm: 'Paralel sürü çalışıyor…',
      phaseSynthesize: 'Son çözüm birleştiriliyor…',
      assemblyLineTitle: 'SYND üretim hattı (alt görevler):',
      assemblyLocalTitle: 'Yerel üretim hattı (0 uzak düğüm • 0 SYND):',
      sharedContractLabel: 'Ortak sözleşme:',
      reassignedBadge: '↻ Yeniden atandı',
      microtasksAssembled: (count) => `${count} alt görev birleştirildi`,
      localReassemblyBadge: 'Yerelde birleştirildi',
      passLabel: (pass, max) => `Tur ${pass}/${max}`,
      earlyExitBadge: 'Erken çıkış ✓',
      refinedBadge: 'İyileştirildi',
      directBadge: 'Doğrudan',
      zeroCreditsLocal: '0 SYND • Yerel',
      e2eBadge: 'Uçtan uca AES-256',
      e2eShortBadge: 'Uçtan uca',
      unexpectedError: 'Ollama ile üretim sırasında beklenmeyen bir hata oluştu.',
      syndFallbackNote:
        'İpucu: Ağ rozeti olan bir model seçin, Otomatik veya Yerel moda geçin ya da çalışan düğümde model için yeterli RAM olduğunu ve Ollama’nın hazır olduğunu doğrulayın.',
    },
    codeViewer: {
      emptyTitle: 'Kod çalışma alanı',
      streamingBadge: 'Aktarılıyor',
      linesActive: (count) => `${count} satır • Sözdizimi renklendirmesi açık`,
      emptySubtitle: 'Üretilen kod burada anlık olarak görünecek',
      snippetLabel: (idx, lang) => `Kod parçası #${idx + 1} (${lang})`,
      preview: 'Önizleme',
      edit: 'Düzenle',
      copied: 'Kopyalandı!',
      copy: 'Kopyala',
      save: 'Kaydet',
      saved: 'Kaydedildi!',
      saveError: 'Dosya kaydedilemedi.',
      readyTitle: 'Vibe Coding’e hazır',
      readyDescription:
        'Soldaki sohbette bir istem gönderin. Yerel Ollama modelinizin ürettiği kod, sözdizimi renklendirmesiyle burada otomatik olarak gösterilir.',
      readyPill: '%100 yerel ve gizli çalışma • Kişisel veri gönderilmez',
    },
    network: {
      title: 'SYNDICATE AI ağı ve kredileri',
      coordinatorOnline: 'Koordinatör bağlı',
      coordinatorOffline: 'Koordinatör çevrimdışı',
      refreshTooltip: 'Sıralamayı ve anlık işlem gücünü yenile',
      creditsTitle: 'SYND kredileri',
      sharingActive: 'Paylaşım açık',
      paused: 'Duraklatıldı',
      ratePrefix: 'İşlem gücü paylaşım getirisi:',
      rateUnit: (rate, tier) => `+${rate.toFixed(2)} SYND/dk (${tier} seviyesi)`,
      syncing: 'Eşitleniyor…',
      deactivateSharing: 'Paylaşım modunu durdur',
      activateSharing: 'Paylaşım modunu başlat',
      lastHeartbeat: 'Son canlılık sinyali:',
      nodeProfile: 'Anonim düğüm profili',
      detecting: 'Algılanıyor…',
      integratedNa: 'Tümleşik / Yok',
      noDedicatedGpu: 'Ayrı GPU yok',
      onlineNodes: 'Çevrimiçi düğümler',
      sharingNodes: 'Şu an paylaşanlar',
      livePowerTitle: 'SYNDICATE AI anlık işlem gücü',
      livePowerSubtitle: 'CPU ölçümü ve GPU sınıfına göre kalibrasyon',
      livePowerEstLabel: 'Kalibre edilmiş güç',
      cpuBenchmarkLabel: 'CPU performans testi',
      nodeComputeLabel: 'Düğümün işlem gücü',
      cpuCoresLabel: 'CPU çekirdekleri',
      ramTotalLabel: 'Anlık RAM',
      vramTotalLabel: 'GPU VRAM',
      activelySharingLabel: 'Şu anda paylaşanlar:',
      readyWorkersLabel: 'Hazır çalışanlar',
      activeJobsLabel: 'Etkin uzak görevler',
      workerReadyBadge: (count) => `Çalışan hazır • ${count} model`,
      workerBusyBadge: (count) => `${count} görev çalışıyor`,
      settlementsTitle: 'Canlı görevler ve ödemeler',
      settlementsEmpty: 'Henüz hiçbir dağıtık görevin ödemesi tamamlanmadı.',
      settlementEarned: 'Kazanılan',
      settlementSpent: 'Harcanan',
      settlementNetwork: 'Ağ',
      verifiedIdentityBadge: 'Doğrulanmış ECDSA kimliği',
      workerE2eBadge: 'Uçtan uca şifreli kanal hazır',
      privacyTitle: 'Kişisel veri toplanmaz',
      privacyBody:
        'Syndicate AI kişisel verileri, IP adreslerini, makine adlarını veya sohbet geçmişini toplamaz ve saklamaz. Yerel mod tamamen cihazda çalışır. Ağ ve Sürü modlarındaki istemler uçtan uca şifrelenir (ECDH P-256 + AES-256-GCM); koordinatör yalnızca şifreli veriyi iletir.',
      leaderboardTitle: 'Etkin düğüm sıralaması',
      topCount: (count) => `${count} etkin`,
      noNodes: 'Şu anda etkin düğüm yok.',
      startServerHint: 'Canlı sıralamayı görmek için koordinasyon sunucusunu başlatın.',
      youSuffix: '(Siz)',
      statusSharing: 'Paylaşım açık',
      statusOnline: 'Çevrimiçi',
      statusOffline: 'Çevrimdışı',
      tierDescriptions: {
        S: 'RAM ≥ 64 GB veya GPU VRAM ≥ 24 GB',
        A: 'RAM ≥ 32 GB veya GPU VRAM ≥ 12 GB',
        B: 'RAM ≥ 16 GB',
        C: 'Temel yapılandırma',
      },
    },
    settings: {
      title: 'Düğüm ve yapay zekâ ayarları',
      subtitle: 'Dili, kaynak paylaşımını, SYND sunucusunu ve Ollama’yı yapılandırın',
      tabGeneral: 'Genel',
      tabProfile: 'Profil',
      sharingTitle: 'Kaynak paylaşımı (Paylaşım modu)',
      sharingDesc: (rate, tier) =>
        `Her 5 saniyede bir canlılık sinyali gönderir ve dakikada ${rate.toFixed(2)} SYND kredisi kazandırır (${tier} seviyesi)`,
      privacyNoticeTitle: 'Tasarımda gizlilik güvencesi',
      privacyNoticeBody:
        'Anonim bir takma ad kullanın. Syndicate AI e-posta adreslerini, IP adreslerini, cihaz adlarını, istemleri veya kodu toplamaz.',
      languageLabel: 'Arayüz dili',
      languageIt: 'Italiano',
      languageEn: 'English',
      nodeNameLabel: 'Anonim düğüm takma adı',
      nodeNamePlaceholder: 'Ör. SYND-Alpha-01',
      serverUrlLabel: 'SYND koordinasyon sunucusu adresi',
      ollamaUrlLabel: 'Yerel Ollama uç noktası',
      defaultModelLabel: 'Varsayılan model',
      tieringRulesTitle: 'İlk sürümün seviye kuralları:',
      tierS: 'S seviyesi: RAM ≥ 64 GB veya VRAM ≥ 24 GB (+0,20/dk)',
      tierA: 'A seviyesi: RAM ≥ 32 GB veya VRAM ≥ 12 GB (+0,15/dk)',
      tierB: 'B seviyesi: RAM ≥ 16 GB (+0,10/dk)',
      tierC: 'C seviyesi: Diğer yapılandırmalar (+0,05/dk)',
      cancel: 'İptal',
      save: 'Ayarları kaydet',
      saving: 'Kaydediliyor…',
    },
    engineAdvisor: {
      title: 'SYND düğümünüzü analiz etti.',
      subtitle: 'Vibe Coding’den en iyi sonucu almak için şu motoru öneriyoruz:',
      allianceNote: 'Bu motor sizin için uygun.',
      bestMatchBadge: 'Donanımınıza en uygun',
      proNodeBadge: 'Üst düzey düğüm algılandı',
      proPremiumTag: 'DeepSeek-V2 üst düzey öneri',
      sizeLabel: 'Boyut',
      installAndActivate: 'Motoru kur ve etkinleştir',
      activateNow: 'Motoru etkinleştir',
      readyBadge: 'Hazır • Etkin',
      downloadingBadge: 'İndiriliyor',
      recommendedBadge: 'Önerilen',
      cancelDownload: 'İndirmeyi iptal et',
      libraryLink: 'Ollama kitaplığındaki tüm motorlara göz atın',
      ollamaRequiredTitle: 'SYND motorlarını çalıştırmak için Ollama gerekir',
      ollamaRequiredDesc:
        'SYND tarafından önerilen yapay zekâ motorlarını indirip etkinleştirmek için Ollama’yı yerel olarak kurun veya başlatın.',
      downloadOllama: 'Ollama’yı indir',
      retryCheck: 'Tekrar kontrol et',
      continueToApp: 'Çalışma alanına geç',
    },
    tutorial: {
      badge: 'REHBER VE MANİFESTO',
      title: 'Syndicate AI’ya hoş geldiniz',
      subtitle: 'Başlamak için gerekenler: amacımız, SYND kredileri ve kod üretme adımları.',
      close: 'Kapat',
      tabManifesto: '1. Manifesto',
      tabHowItWorks: '2. Nasıl çalışır?',
      tabEarn: '3. Kredi kazan',
      tabSpend: '4. Görev çalıştır',
      manifestoSlogan: '“Bir makine araçtır. Sendika ise silahtır.”',
      manifestoPitch:
        'Cursor ve Copilot, fikrî emeğinizi büyük teknoloji şirketlerine kiralar ve size ait kaynak kodunu eğitim verisine dönüştürür. İlk Geliştiriciler Sendikası olan SYND ile donanımınızın boşta kalan gücünü toplulukla paylaşabilir, yerel ve dağıtık yapay zekâyı gizliliğinizi koruyarak çalıştırabilir ve üretilen kodun sahibi olarak kalabilirsiniz.',
      manifestoCards: [
        {
          title: 'Size ait kalan kod',
          desc: 'Aylık abonelik, kapalı bir buluta bağımlılık ya da kaynak kodunuzla model eğitimi yok. Üretilen her satır tamamen size ait.',
        },
        {
          title: 'Kapsamlı gizlilik (kişisel veri toplanmaz)',
          desc: 'Hesap, e-posta, ad veya IP takibi yok. Yerel modda veriler cihazınızdan çıkmaz. Ağ modunda görevler uçtan uca şifrelenmiş küçük parçalara ayrılır.',
        },
        {
          title: 'Sendikanın ortak işlem gücü',
          desc: 'Sıradan bir dizüstü bilgisayar bile katkıda bulunabilir. Bilgisayarınız boşta kaldığında işlem gücünü paylaşın; ihtiyaç duyduğunuzda geliştirici topluluğunun ortak gücünden yararlanın.',
        },
      ],
      howIntro:
        'Syndicate AI, yerel yapay zekâyı ilk kez kullananların da kolayca başlayabilmesi için tasarlandı. Çalışma alanında üç panel var:',
      howPanels: [
        {
          step: 'Sol · Sohbet ve denetimler',
          title: 'Ne oluşturmak istediğinizi açıklayın',
          desc: 'Qwen 2.5 Coder gibi bir model seçin. Ardından Yerel, Otomatik, Ağ veya Sürü yönlendirme modlarından birini seçip ne geliştirmek istediğinizi anlatın.',
        },
        {
          step: 'Orta · Kod çalışma alanı',
          title: 'Kodu inceleyin, düzenleyin ve kaydedin',
          desc: 'Üretilen her kod bloğu burada sözdizimi renklendirmesiyle anlık olarak görünür. Kodu düzenleyebilir, tek tıklamayla kopyalayabilir veya dosyaya kaydedebilirsiniz.',
        },
        {
          step: 'Sağ · SYNDICATE AI ağı ve kredileri',
          title: 'İşlem gücünüzü paylaşın ve bakiyenizi takip edin',
          desc: 'Paylaşım modunu tek tıklamayla açıp kapatın, SYND kredisi bakiyenizi takip edin, topluluğun anlık işlem gücünü ve anonim sıralamayı görüntüleyin.',
        },
      ],
      howEngineTitle: 'Ollama ve Derin döngü nedir?',
      howEngineBody:
        'Ollama, yapay zekâ modellerini bilgisayarınızda çalıştıran ücretsiz yerel motordur. Ayarlar → Genel bölümünden donanımınıza en uygun modeli otomatik olarak kurabilirsiniz. Derin döngü (Kapalı / 2× Ekonomik / 3× En yüksek), son kodu vermeden önce hızlı bir taslak oluşturur ve taslağı arka planda hata açısından denetler.',
      earnIntro:
        'Kredi kartı veya gerçek para gerekmez. İlk kez kaydolduğunda her makine ağı denemek için otomatik olarak 2 SYND kredisi alır. Topluluğa iki şekilde katkıda bulunarak daha fazla SYND kazanabilirsiniz:',
      earnMethod1Title: '1) Paylaşım modu — Bilgisayarınız boşta kaldığında kredi kazanın',
      earnMethod1Body:
        'Bilgisayarınız boşta kaldığında sağ panelde “Paylaşım modunu başlat” seçeneğine tıklayın. Düğümünüz her 5 saniyede bir anonim canlılık sinyali gönderir ve donanım seviyenize göre dakika başına SYND kredisi kazanır. Görev çalıştırdığında seviye katsayısına (TF) göre ayrıca kredi alır:',
      earnTierHeaders: {
        tier: 'Seviye',
        hardware: 'Algılanan donanım',
        rate: 'Paylaşım / Görev (TF)',
      },
      earnTiers: [
        { tier: 'S seviyesi', hardware: 'RAM ≥ 64 GB veya VRAM ≥ 24 GB', rate: '+0,20 SYND/dk • TF 0,20/sn' },
        { tier: 'A seviyesi', hardware: 'RAM ≥ 32 GB veya VRAM ≥ 12 GB', rate: '+0,15 SYND/dk • TF 0,15/sn' },
        { tier: 'B seviyesi', hardware: 'RAM ≥ 16 GB', rate: '+0,10 SYND/dk • TF 0,10/sn' },
        { tier: 'C seviyesi', hardware: 'Temel yapılandırma', rate: '+0,05 SYND/dk • TF 0,05/sn' },
      ],
      earnMethod2Title: '2) Diğer düğümler için görev çalıştırın — Doğrudan eşler arası ödeme',
      earnMethod2Body:
        'Paylaşım modu ve Ollama açıkken başka bir geliştirici modellerinizden birine uygun görev gönderirse, düğümünüz görevi arka planda işler. Doğrudan aldığınız ödeme seviye katsayısı (TF) × saniye olarak hesaplanır (S: 0,20 · A: 0,15 · B: 0,10 · C: 0,05).',
      earnPrivacyTitle: 'Paylaşım modu kişisel dosyalarım için güvenli mi?',
      earnPrivacyBody:
        'Evet. Çalışan düğümler kodlama istemlerini yalnızca yalıtılmış biçimde Ollama’da çalıştırır; dosyalarınıza, klasörlerinize, tarayıcı geçmişinize veya kimlik bilgilerinize erişmez.',
      spendIntro:
        'Sohbetin hemen üstündeki Yönlendirme seçicisinden her istemin nerede çalışacağını belirleyebilirsiniz:',
      spendModes: [
        {
          badge: '0 SYND',
          title: 'Yerel',
          cost: 'Her zaman ücretsiz',
          desc: 'Yalnızca kendi Ollama kurulumunuzda çalışır. Veriler cihazınızda kalır ve SYND harcanmaz.',
        },
        {
          badge: 'Akıllı',
          title: 'Otomatik',
          cost: 'Model kuruluysa 0 SYND',
          desc: 'Model yerelde kuruluysa kendi makinenizi kullanır. Aksi hâlde görevi SYND ağına yönlendirir.',
        },
        {
          badge: '1 düğüm',
          title: 'Ağ',
          cost: 'Saniye başına ödeme',
          desc: 'Uçtan uca şifrelenmiş tek bir görevi, makinenizden daha güçlü ve müsait bir uzak düğüme gönderir.',
        },
        {
          badge: 'Yapay zekâ fabrikası',
          title: 'Sürü (üretim hattı)',
          cost: 'Paralel alt görevler',
          desc: 'Göreve bir özet kimliği atar, işi etkin düğümlere dağıtılan 2–5 paralel alt göreve böler ve sonuçları yerelde birleştirir. Hiçbir çalışan düğüm projenin tamamını görmez.',
        },
      ],
      spendAssemblyTitle: 'Sürü modundaki üretim hattı 3 adımda nasıl çalışır?',
      spendAssemblySteps: [
        '1. Yerel görev yöneticisi (0 SYND): Göreve bir özet kimliği (ör. #a1b2c3d4) atar, ortak arayüzleri tanımlar ve görevi parçalara ayırır.',
        '2. Uçtan uca şifreli çalışanlar: Her uzak düğüm yalnızca kendisine ayrılan parçayı görür. Bağlantı kesilirse görev otomatik olarak yeniden atanır ve bağlantısı kesilen düğüm 0 SYND kazanır.',
        '3. Yerelde birleştirme (0 SYND): Tamamlanan parçalar sırayla döner ve kendi makinenizde birleştirilir.',
      ],
      spendCostTitle: 'Uzak bir görevin maliyeti ne kadar?',
      spendCostFormula:
        'Maliyet = Görevi çalıştıran düğümün seviye katsayısı (TF) × saniye (S: 0,20 · A: 0,15 · B: 0,10 · C: 0,05 SYND/sn)',
      spendCostExample:
        'Örnek: Her yeni makine 2 ücretsiz SYND kredisiyle başlar. Göreviniz S seviyesi bir düğümde (TF 0,20) 10 saniye çalışırsa, düğümün sahibine doğrudan 2,00 SYND (0,20 × 10 sn) ödersiniz. C seviyesi bir düğümde (TF 0,05) 10 saniyenin maliyeti 0,50 SYND’dir.',
      stepCounter: (current, total) => `${total} adımdan ${current}. adım`,
      prev: 'Geri',
      next: 'İleri',
      startCoding: 'Kodlamaya başla',
    },
  },
};
