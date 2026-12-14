package cat.tramits.habitatge.business;

import cat.tramits.habitatge.model.DocumentDni;
import cat.tramits.habitatge.model.Solicitant;
import org.springframework.stereotype.Service;

import java.util.Locale;

/**
 * Consulta de dades d'identitat (Via Oberta / DGP) abans de registrar la sol·licitud.
 * La consulta necessita el numero del document i el numero de suport del document fisic.
 */
@Service
public class VerificacioIdentitatService {

    public String verificar(Solicitant solicitant) {
        DocumentDni dni = solicitant.getDni();
        String numeroSuport = dni.getIdesp().trim().toUpperCase(Locale.ROOT);
        if (numeroSuport.length() < 9) {
            throw new SollicitudInvalidaException("numeroSuport",
                    "El número de soporte del documento no es válido.");
        }
        return dni.getNumero().trim().toUpperCase(Locale.ROOT);
    }
}
