package cat.tramits.habitatge.business;

import cat.tramits.habitatge.model.Solicitant;
import cat.tramits.habitatge.model.TipusDocument;
import org.springframework.stereotype.Service;

import java.util.Locale;

/**
 * Consulta de dades d'identitat (Via Oberta / DGP) abans de registrar la sol·licitud.
 * La consulta necessita el numero del document (DNI o NIE) i el numero de suport del document fisic.
 */
@Service
public class VerificacioIdentitatService {

    public String verificar(Solicitant solicitant) {
        boolean nie = solicitant.getTipusDocument() == TipusDocument.NIE;
        String numero = nie ? solicitant.getNie().getNumero() : solicitant.getDni().getNumero();
        String suport = nie ? solicitant.getNie().getNumeroSuport() : solicitant.getDni().getIdesp();
        String numeroSuport = suport.trim().toUpperCase(Locale.ROOT);
        if (numeroSuport.length() < 9) {
            throw new SollicitudInvalidaException("numeroSuport",
                    "El número de soporte del documento no es válido.");
        }
        return numero.trim().toUpperCase(Locale.ROOT);
    }
}
