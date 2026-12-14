package cat.tramits.habitatge.model;

import java.time.OffsetDateTime;

public record JustificantRegistre(
        String numeroRegistre,
        String codiExpedient,
        OffsetDateTime dataPresentacio,
        String idServei,
        String nomSolicitant,
        int documentsAdjunts) {
}
