package cat.tramits.habitatge.business;

import cat.tramits.habitatge.data.SollicitudRepository;
import cat.tramits.habitatge.model.JustificantRegistre;
import cat.tramits.habitatge.model.Solicitant;
import cat.tramits.habitatge.model.Sollicitud;
import cat.tramits.habitatge.model.TipusDocument;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.time.LocalDate;
import java.time.Period;
import java.time.ZoneId;
import java.util.regex.Pattern;

@Service
public class SollicitudService {

    public static final String ID_SERVEI = "HAB020SOL2";
    static final int EDAT_MAXIMA = 35;

    private static final Logger LOG = LoggerFactory.getLogger(SollicitudService.class);
    private static final Pattern FORMAT_DNI = Pattern.compile("^[0-9]{8}[A-Z]$");
    private static final Pattern FORMAT_NIE = Pattern.compile("^[XYZ][0-9]{7}[A-Z]$");

    private final VerificacioIdentitatService verificacioIdentitat;
    private final SollicitudRepository repository;

    public SollicitudService(VerificacioIdentitatService verificacioIdentitat, SollicitudRepository repository) {
        this.verificacioIdentitat = verificacioIdentitat;
        this.repository = repository;
    }

    public JustificantRegistre presentar(Sollicitud sollicitud) {
        validar(sollicitud);
        Solicitant solicitant = sollicitud.getSolicitant();
        String documentVerificat = verificacioIdentitat.verificar(solicitant);
        String nom = solicitant.getNom().trim() + " " + solicitant.getPrimerCognom().trim();
        JustificantRegistre justificant = repository.registrar(sollicitud, nom);
        LOG.info("Sollicitud registrada numeroRegistre={} expedient={} tipusDocument={} document={}",
                justificant.numeroRegistre(), justificant.codiExpedient(),
                solicitant.getTipusDocument(), emmascarar(documentVerificat));
        return justificant;
    }

    private void validar(Sollicitud sollicitud) {
        if (sollicitud == null || sollicitud.getSolicitant() == null) {
            throw new SollicitudInvalidaException("solicitant", "Cal indicar les dades de la persona sol·licitant.");
        }
        Solicitant s = sollicitud.getSolicitant();
        if (s.getTipusDocument() == null) {
            throw new SollicitudInvalidaException("tipusDocument", "Cal indicar el tipus de document identificatiu.");
        }
        if (s.getTipusDocument() == TipusDocument.DNI
                && (s.getDni() == null || s.getDni().getNumero() == null
                    || !FORMAT_DNI.matcher(s.getDni().getNumero().trim().toUpperCase()).matches())) {
            throw new SollicitudInvalidaException("numeroDocument", "El DNI indicat no té un format vàlid.");
        }
        if (s.getTipusDocument() == TipusDocument.NIE
                && (s.getNie() == null || s.getNie().getNumero() == null
                    || !FORMAT_NIE.matcher(s.getNie().getNumero().trim().toUpperCase()).matches())) {
            throw new SollicitudInvalidaException("numeroDocument", "El NIE indicat no té un format vàlid.");
        }
        if (isBlank(s.getNom()) || isBlank(s.getPrimerCognom())) {
            throw new SollicitudInvalidaException("nom", "Cal indicar el nom i el primer cognom.");
        }
        if (s.getDataNaixement() == null
                || Period.between(s.getDataNaixement(), LocalDate.now(ZoneId.of("Europe/Madrid"))).getYears() > EDAT_MAXIMA) {
            throw new SollicitudInvalidaException("dataNaixement",
                    "Aquest ajut és per a persones que tinguin 35 anys o menys.");
        }
        if (sollicitud.getHabitatge() == null || isBlank(sollicitud.getHabitatge().getMunicipi())) {
            throw new SollicitudInvalidaException("habitatge", "Cal indicar les dades de l'habitatge llogat.");
        }
        if (sollicitud.getDocuments() == null || sollicitud.getDocuments().isEmpty()) {
            throw new SollicitudInvalidaException("documents", "Cal adjuntar el formulari de sol·licitud desat.");
        }
        if (!sollicitud.isDeclaracioResponsable()) {
            throw new SollicitudInvalidaException("declaracioResponsable",
                    "Cal acceptar la declaració responsable per enviar la sol·licitud.");
        }
        sollicitud.setIdServei(ID_SERVEI);
    }

    private static boolean isBlank(String valor) {
        return valor == null || valor.isBlank();
    }

    private static String emmascarar(String document) {
        return "*****" + document.substring(document.length() - 4);
    }
}
