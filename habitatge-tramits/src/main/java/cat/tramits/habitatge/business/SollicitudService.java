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
        verificacioIdentitat.verificar(solicitant);
        String nom = solicitant.getNom().trim() + " " + solicitant.getPrimerCognom().trim();
        JustificantRegistre justificant = repository.registrar(sollicitud, nom);
        LOG.info("Sollicitud registrada numeroRegistre={} expedient={} tipusDocument={}",
                justificant.numeroRegistre(), justificant.codiExpedient(), solicitant.getTipusDocument());
        return justificant;
    }

    private void validar(Sollicitud sollicitud) {
        if (sollicitud == null || sollicitud.getSolicitant() == null) {
            throw new SollicitudInvalidaException("solicitant", "Debe indicar los datos de la persona solicitante.");
        }
        Solicitant s = sollicitud.getSolicitant();
        if (s.getTipusDocument() == null) {
            throw new SollicitudInvalidaException("tipusDocument", "Debe indicar el tipo de documento identificativo.");
        }
        if (s.getTipusDocument() == TipusDocument.DNI
                && (s.getDni() == null || s.getDni().getNumero() == null
                    || !FORMAT_DNI.matcher(s.getDni().getNumero().trim().toUpperCase()).matches())) {
            throw new SollicitudInvalidaException("numeroDocument", "El DNI indicado no tiene un formato válido.");
        }
        if (s.getTipusDocument() == TipusDocument.DNI && isBlank(s.getDni().getIdesp())) {
            throw new SollicitudInvalidaException("numeroSuport", "Debe indicar el número de soporte del documento.");
        }
        if (s.getTipusDocument() == TipusDocument.NIE
                && (s.getNie() == null || s.getNie().getNumero() == null
                    || !FORMAT_NIE.matcher(s.getNie().getNumero().trim().toUpperCase()).matches())) {
            throw new SollicitudInvalidaException("numeroDocument", "El NIE indicado no tiene un formato válido.");
        }
        if (s.getTipusDocument() == TipusDocument.NIE && isBlank(s.getNie().getNumeroSuport())) {
            throw new SollicitudInvalidaException("numeroSuport", "Debe indicar el número de soporte del documento.");
        }
        if (isBlank(s.getNom()) || isBlank(s.getPrimerCognom())) {
            throw new SollicitudInvalidaException("nom", "Debe indicar el nombre y el primer apellido.");
        }
        if (massaLlarg(s.getNom()) || massaLlarg(s.getPrimerCognom()) || massaLlarg(s.getSegonCognom())) {
            throw new SollicitudInvalidaException("nom", "El nombre y los apellidos no pueden superar los 80 caracteres.");
        }
        if (s.getDataNaixement() == null
                || Period.between(s.getDataNaixement(), LocalDate.now(ZoneId.of("Europe/Madrid"))).getYears() > EDAT_MAXIMA) {
            throw new SollicitudInvalidaException("dataNaixement",
                    "Esta ayuda es para personas que tengan 35 años o menos.");
        }
        if (sollicitud.getHabitatge() == null || isBlank(sollicitud.getHabitatge().getMunicipi())) {
            throw new SollicitudInvalidaException("habitatge", "Debe indicar los datos de la vivienda alquilada.");
        }
        if (sollicitud.getHabitatge().getImportLloguerMensual() == null
                || sollicitud.getHabitatge().getImportLloguerMensual().signum() <= 0) {
            throw new SollicitudInvalidaException("importLloguerMensual", "Debe indicar el importe mensual del alquiler.");
        }
        if (sollicitud.getDocuments() == null
                || sollicitud.getDocuments().stream().noneMatch(d -> d != null && "FORMULARI".equals(d.getTipus()))) {
            throw new SollicitudInvalidaException("documents", "Debe adjuntar el formulario de solicitud guardado.");
        }
        if (!sollicitud.isDeclaracioResponsable()) {
            throw new SollicitudInvalidaException("declaracioResponsable",
                    "Debe aceptar la declaración responsable para enviar la solicitud.");
        }
        sollicitud.setIdServei(ID_SERVEI);
    }

    private static boolean massaLlarg(String valor) {
        return valor != null && valor.length() > 80;
    }

    private static boolean isBlank(String valor) {
        return valor == null || valor.isBlank();
    }

}
