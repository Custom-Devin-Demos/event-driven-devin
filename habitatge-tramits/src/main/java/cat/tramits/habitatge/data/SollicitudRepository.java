package cat.tramits.habitatge.data;

import cat.tramits.habitatge.model.JustificantRegistre;
import cat.tramits.habitatge.model.Sollicitud;

import java.util.List;
import java.util.Optional;

public interface SollicitudRepository {
    JustificantRegistre registrar(Sollicitud sollicitud, String nomSolicitant);

    Optional<JustificantRegistre> cercar(String numeroRegistre);

    List<JustificantRegistre> totes();

    void buidar();
}
