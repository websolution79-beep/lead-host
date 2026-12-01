# Videochiamate di qualifica: pilota

La funzione e spenta in assenza di `TEAM_VIDEO_CALLS_ENABLED=true`. Non richiede
modifiche ai permessi Google esistenti, alle presenze, alla pipeline o al marketplace.

Con `TEAM_VIDEO_CALLS_DEMO=true` e la funzione operativa disattivata, il menu
mostra il calendario dimostrativo agli admin e ai membri attivi. Gli appuntamenti
sono conservati solo nello stato della pagina e si azzerano al ricaricamento.
Le API operative e i pulsanti nella scheda lead e nel dettaglio Team rimangono
disabilitati; non servono migrazione o credenziali Google per la sola demo.

Per un pilota sul dominio live, senza abilitazione globale, configurare
`TEAM_VIDEO_CALLS_PILOT_OPERATOR` (superadmin e recapito interno degli inviti)
e `TEAM_VIDEO_CALLS_PILOT_MEMBER` (profilo Team attivo e relativo account Google).
Mantenere `TEAM_VIDEO_CALLS_ENABLED` disattivata. Il pilota non consulta il CRM
e gli appuntamenti di prova non sono legati a lead reali. Concludere il pilota
annullando tutti gli eventi di prova prima di rimuovere le due variabili.

1. In un ambiente di test, applicare `202612010001_team_video_calls.sql`. La
   migrazione aggiunge esclusivamente tabelle, vincoli e audit delle videochiamate.
   Lasciare RLS attiva. Usare un database isolato per il collaudo.
2. Nel progetto Google Cloud del pilota, abilitare Calendar API e creare un client
   OAuth Web. Impostare la callback esatta
   `<origine>/api/admin/video-calls/google/callback`. In Testing aggiungere solo i due
   account fittizi del pilota. Non usare Testing come configurazione permanente
   (i refresh token degli account esterni scadono dopo sette giorni).
3. Configurare lato server `VIDEO_GOOGLE_CLIENT_ID`,
   `VIDEO_GOOGLE_CLIENT_SECRET`, `VIDEO_GOOGLE_ORIGIN` (es. l'origine preview esatta)
   e `VIDEO_GOOGLE_ENCRYPTION_KEY` (32 byte casuali codificati Base64, custoditi
   come secret; non ruotare senza procedura di riassociazione). Poi abilitare
   `TEAM_VIDEO_CALLS_ENABLED=true` solo nel pilota.
4. Collegare i due account da Videochiamate e abilitarli nel dettaglio Team.
   Verificare che un blocco sul calendario principale appaia solo come assenza
   di slot, che il calendario secondario appaia su Google e che il membro
   assegnato possa condurre Meet. L'invito Google parte dall'account di lavoro
   collegato: preferire account professionali se non si vuole esporre un
   indirizzo personale al proprietario.
5. Con un recapito fittizio, provare simultaneita, riprova dopo timeout, spostamento,
   annullamento, revoca del collegamento e accesso diretto con account PM.
   Gli eventi Google si gestiscono da Lead Host; modifiche manuali al secondario
   non vengono importate. Gli eventi privati del calendario principale non vengono
   scaricati. Gli appuntamenti creati restano su Google quando si scollega l'account;
   per gestirli occorre ricollegare lo stesso account.

Disattivare la flag nasconde menu e funzioni senza scritture sulle tabelle
operative. Non disattivarla lasciando appuntamenti attivi senza un piano di
gestione: gli eventi Google gia creati non vengono rimossi automaticamente.
