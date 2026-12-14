package cat.tramits.habitatge.data;

import cat.tramits.habitatge.model.JustificantRegistre;
import cat.tramits.habitatge.model.Sollicitud;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicInteger;

/** Registre electronic en memoria (en produccio, taula REG_SOLLICITUD). */
@Repository
public class SollicitudRepositoryMemoria implements SollicitudRepository {

    private static final ZoneId ZONA = ZoneId.of("Europe/Madrid");

    private static final int CAPACITAT = 1000;

    private final Map<String, JustificantRegistre> registre = Collections.synchronizedMap(
            new LinkedHashMap<>() {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, JustificantRegistre> eldest) {
                    return size() > CAPACITAT;
                }
            });
    private final AtomicInteger sequencia = new AtomicInteger(4120);

    @Override
    public JustificantRegistre registrar(Sollicitud sollicitud, String nomSolicitant) {
        OffsetDateTime ara = OffsetDateTime.now(ZONA);
        int seq = sequencia.incrementAndGet();
        String numero = String.format("%d/%07d", ara.getYear(), seq);
        String expedient = String.format("%s-%d-%06d", sollicitud.getIdServei(), ara.getYear(), seq);
        JustificantRegistre justificant = new JustificantRegistre(
                numero, expedient, ara, sollicitud.getIdServei(), nomSolicitant, sollicitud.getDocuments().size());
        registre.put(numero, justificant);
        return justificant;
    }

    @Override
    public Optional<JustificantRegistre> cercar(String numeroRegistre) {
        return Optional.ofNullable(registre.get(numeroRegistre));
    }

    @Override
    public List<JustificantRegistre> totes() {
        synchronized (registre) {
            return new ArrayList<>(registre.values());
        }
    }

    @Override
    public void buidar() {
        registre.clear();
    }
}
